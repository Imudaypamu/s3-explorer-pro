'use strict';
/**
 * S3 bucket/prefix analytics from a ListObjectsV2 listing:
 * size by prefix / extension / storage class, age distribution, Hive partition
 * discovery, small-file detection (Spark/Athena/Glue performance), stale data,
 * monthly storage cost estimate and actionable recommendations.
 */

// Approximate us-east-1 $/GB-month list prices.
const PRICE = { STANDARD: 0.023, INTELLIGENT_TIERING: 0.023, STANDARD_IA: 0.0125, ONEZONE_IA: 0.01, GLACIER_IR: 0.004, GLACIER: 0.0036, DEEP_ARCHIVE: 0.00099, REDUCED_REDUNDANCY: 0.024, EXPRESS_ONEZONE: 0.16 };
const GB = 1024 ** 3; const MB = 1024 ** 2; const DAY = 86400e3;
const AGE_BUCKETS = [[7, '< 7 days'], [30, '7–30 days'], [90, '1–3 months'], [180, '3–6 months'], [365, '6–12 months'], [730, '1–2 years'], [Infinity, '> 2 years']];

function ext(key) {
  const base = key.split('/').pop();
  if (/\.(snappy|gz|zstd|lz4|bz2|zst)\.parquet$/i.test(base)) return 'parquet';
  const m = base.match(/\.([a-z0-9]{1,10})(\.(gz|bz2|zst|snappy|lz4|zip))?$/i);
  if (!m) return /^part-\d+/.test(base) ? '(part file)' : '(none)';
  return (m[1] + (m[3] ? '.' + m[3] : '')).toLowerCase();
}

function analyze(objects, o = {}) {
  const now = o.now ? +new Date(o.now) : Date.now();
  const prefix = o.prefix || '';
  const smallThreshold = (o.smallFileMB || 32) * MB;
  const totals = { objects: 0, bytes: 0, zeroByte: 0, folderMarkers: 0, monthlyCost: 0 };
  const byPrefix = new Map(); const byExt = new Map(); const byClass = new Map(); const dirs = new Map(); const partCols = new Map();
  const ages = AGE_BUCKETS.map(([, label]) => ({ label, objects: 0, bytes: 0 }));
  let oldest = null; let newest = null; const largest = [];
  for (const ob of objects) {
    const key = ob.Key; const size = +ob.Size || 0; const cls = ob.StorageClass || 'STANDARD';
    if (key.endsWith('/') && size === 0) { totals.folderMarkers++; continue; }
    totals.objects++; totals.bytes += size; if (!size) totals.zeroByte++;
    totals.monthlyCost += (size / GB) * (PRICE[cls] ?? PRICE.STANDARD);
    const rest = key.slice(prefix.length);
    const top = rest.includes('/') ? rest.split('/')[0] + '/' : '(root files)';
    acc(byPrefix, top, size); acc(byExt, ext(key), size); acc(byClass, cls, size);
    const lm = ob.LastModified ? +new Date(ob.LastModified) : now; const age = (now - lm) / DAY;
    const bi = AGE_BUCKETS.findIndex(([d]) => age < d); ages[bi].objects++; ages[bi].bytes += size;
    if (oldest === null || lm < oldest) oldest = lm; if (newest === null || lm > newest) newest = lm;
    const dir = key.includes('/') ? key.slice(0, key.lastIndexOf('/') + 1) : '';
    const dd = dirs.get(dir) || { dir, files: 0, bytes: 0, small: 0, newest: 0 };
    dd.files++; dd.bytes += size; if (size > 0 && size < smallThreshold) dd.small++; dd.newest = Math.max(dd.newest, lm); dirs.set(dir, dd);
    key.split('/').slice(0, -1).forEach((seg) => {
      const m = seg.match(/^([A-Za-z_][\w-]*)=(.+)$/);
      if (m) { const c = partCols.get(m[1]) || { column: m[1], values: new Set(), bytes: 0, objects: 0, sample: [] }; c.values.add(m[2]); c.bytes += size; c.objects++; partCols.set(m[1], c); }
    });
    insertTop(largest, { key, size, storageClass: cls, lastModified: ob.LastModified || null }, 50);
  }
  const list = (m) => [...m.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.bytes - a.bytes);
  const dirList = [...dirs.values()].map((d) => ({ ...d, avg: d.bytes / d.files, smallRatio: d.small / d.files }));
  const smallDirs = dirList.filter((d) => d.files >= (o.minFilesForSmall || 20) && d.avg < smallThreshold && d.smallRatio >= 0.8).sort((a, b) => b.files - a.files);
  const smallFiles = dirList.reduce((a, d) => a + d.small, 0);
  const partitions = [...partCols.values()].map((c) => ({ column: c.column, distinct: c.values.size, objects: c.objects, bytes: c.bytes, sample: [...c.values].sort().slice(-3) }));
  const staleBytes = ages.slice(4).reduce((a, b) => a + b.bytes, 0);
  const standardStale = objects.filter((ob) => (ob.StorageClass || 'STANDARD') === 'STANDARD' && (now - +new Date(ob.LastModified || now)) / DAY > 90).reduce((a, ob) => a + (+ob.Size || 0), 0);
  const recs = [];
  if (smallDirs.length) {
    const worst = smallDirs[0];
    recs.push({ severity: smallDirs.some((d) => d.files > 1000) ? 'serious' : 'warning', code: 'S3-SMALL', title: `Small-file problem in ${smallDirs.length} director${smallDirs.length > 1 ? 'ies' : 'y'}`, detail: `${worst.dir || '(root)'} has ${worst.files.toLocaleString()} files averaging ${(worst.avg / MB).toFixed(2)} MB. Many small files slow Spark, Athena and Glue (listing + task overhead) and raise request costs.`, fix: 'Compact to 128 MB–1 GB files: df.repartition(n) / coalesce, Delta OPTIMIZE, Iceberg rewrite_data_files, or Glue groupFiles="inPartition".' });
  }
  if (standardStale > 10 * GB || (totals.bytes && standardStale / totals.bytes > 0.4 && standardStale > GB)) {
    const save = (standardStale / GB) * (PRICE.STANDARD - PRICE.STANDARD_IA);
    recs.push({ severity: 'warning', code: 'S3-LIFECYCLE', title: `${fmtBytes(standardStale)} in STANDARD not modified for 90+ days`, detail: `Moving it to STANDARD_IA would save about $${save.toFixed(2)}/month; Glacier Instant Retrieval saves more.`, fix: 'Add a lifecycle rule (transition to STANDARD_IA / GLACIER_IR after 90 days) or enable Intelligent-Tiering.' });
  }
  if (totals.zeroByte > 0) recs.push({ severity: 'info', code: 'S3-ZERO', title: `${totals.zeroByte} zero-byte objects`, detail: 'Often _SUCCESS markers or failed writes.', fix: 'Ignore _SUCCESS markers or disable them: mapreduce.fileoutputcommitter.marksuccessfuljobs=false.' });
  const csvLike = list(byExt).filter((e) => /^(csv|json|txt|tsv|jsonl)(\.gz)?$/.test(e.name));
  const csvBytes = csvLike.reduce((a, e) => a + e.bytes, 0);
  if (csvBytes > 10 * GB || (totals.bytes > 0 && csvBytes / totals.bytes > 0.5 && csvBytes > GB)) recs.push({ severity: 'warning', code: 'S3-FORMAT', title: `${fmtBytes(csvBytes)} stored as row-based text (CSV/JSON)`, detail: 'Columnar formats are typically 3–10× smaller and far cheaper to scan with Athena/Redshift Spectrum.', fix: 'Convert to Parquet (snappy/zstd) or a table format (Iceberg/Delta/Hudi).' });
  const highCard = partitions.filter((p) => p.distinct > 10000);
  if (highCard.length) recs.push({ severity: 'warning', code: 'S3-PARTITION', title: `High-cardinality partition column: ${highCard.map((p) => p.column).join(', ')}`, detail: 'Over-partitioning creates tiny files and slow query planning.', fix: 'Partition by date (dt) and bucket/cluster high-cardinality keys instead.' });
  const deep = partitions.length > 4; if (deep) recs.push({ severity: 'info', code: 'S3-DEPTH', title: `${partitions.length} partition columns`, detail: 'Deep partition hierarchies multiply small files.', fix: 'Keep 1–3 partition levels.' });
  if (largest[0] && largest[0].size > 5 * GB && ext(largest[0].key) === 'gz') recs.push({ severity: 'info', code: 'S3-GZIP', title: 'Very large gzip object', detail: `${largest[0].key} (${fmtBytes(largest[0].size)}): gzip is not splittable, so one task reads it all.`, fix: 'Use splittable compression (bzip2, zstd in Parquet) or split the file.' });
  return {
    prefix, totals: { ...totals, smallFiles, smallFileRatio: totals.objects ? smallFiles / totals.objects : 0, avgSize: totals.objects ? totals.bytes / totals.objects : 0, oldest, newest, staleBytes, standardStale },
    byPrefix: list(byPrefix), byExt: list(byExt), byClass: list(byClass), ages, largest, smallDirs: smallDirs.slice(0, 200), partitions, recommendations: recs, truncated: !!o.truncated
  };
}

function acc(m, k, size) { const v = m.get(k) || { objects: 0, bytes: 0 }; v.objects++; v.bytes += size; m.set(k, v); }
function insertTop(arr, item, n) { if (arr.length < n || item.size > arr[arr.length - 1].size) { arr.push(item); arr.sort((a, b) => b.size - a.size); if (arr.length > n) arr.pop(); } }
function fmtBytes(b) { const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']; let i = 0; let v = b; while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; } return (i ? v.toFixed(1) : v) + ' ' + u[i]; }

/** Parse "s3://bucket/key/prefix" into parts. */
function parseS3Uri(uri) {
  const m = String(uri || '').trim().match(/^s3a?n?:\/\/([^/]+)\/?(.*)$/i);
  return m ? { bucket: m[1], key: m[2] } : null;
}

/** Deterministic synthetic data-lake listing for demo mode. */
function demoObjects(now = Date.now()) {
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const out = []; const iso = (t) => new Date(t).toISOString();
  const add = (Key, Size, daysAgo, StorageClass = 'STANDARD') => out.push({ Key, Size: Math.round(Size), LastModified: iso(now - daysAgo * DAY), StorageClass });
  for (let d = 0; d < 400; d++) {
    const dt = new Date(now - d * DAY).toISOString().slice(0, 10);
    add(`raw/clickstream/dt=${dt}/events-${dt}.json.gz`, (180 + rnd() * 90) * MB, d, d > 180 ? 'STANDARD_IA' : 'STANDARD');
    if (d < 120) for (let h = 0; h < 24; h += 6) add(`bronze/orders/dt=${dt}/hour=${String(h).padStart(2, '0')}/part-0000${h}-c000.snappy.parquet`, (40 + rnd() * 30) * MB, d);
    if (d < 45) for (let i = 0; i < 48; i++) add(`silver/events_enriched/dt=${dt}/part-${String(i).padStart(5, '0')}-1b2c.c000.snappy.parquet`, (0.2 + rnd() * 1.5) * MB, d);
    if (d < 60) add(`silver/events_enriched/dt=${dt}/_SUCCESS`, 0, d);
  }
  for (let i = 0; i < 24; i++) add(`gold/daily_revenue/part-${String(i).padStart(5, '0')}.snappy.parquet`, (220 + rnd() * 100) * MB, 1);
  for (let i = 0; i < 30; i++) add(`exports/finance/report_${2024 + Math.floor(i / 12)}_${String((i % 12) + 1).padStart(2, '0')}.csv`, (300 + rnd() * 500) * MB, 30 * (30 - i));
  add('archive/legacy_dump_2021.csv.gz', 7.4 * GB, 1100, 'GLACIER');
  add('archive/', 0, 1100);
  add('tmp/spark-staging/attempt_1/part-00000', 0, 3);
  return out;
}

module.exports = { analyze, parseS3Uri, demoObjects, ext, PRICE };
