'use strict';
const { test, run, assert } = require('./harness');
const { analyze, parseS3Uri, demoObjects, ext } = require('../lib/analytics');
const MB = 1024 * 1024;
const now = Date.parse('2026-06-01T00:00:00Z');

test('S3 URI parsing', () => {
  assert.deepStrictEqual(parseS3Uri('s3://bucket/a/b/'), { bucket: 'bucket', key: 'a/b/' });
  assert.deepStrictEqual(parseS3Uri('s3a://lake'), { bucket: 'lake', key: '' });
  assert.strictEqual(parseS3Uri('https://x'), null);
});

test('extension detection', () => {
  assert.strictEqual(ext('a/part-00000-xyz.c000.snappy.parquet'), 'parquet');
  assert.strictEqual(ext('a/events.json.gz'), 'json.gz');
  assert.strictEqual(ext('a/part-00000'), '(part file)');
  assert.strictEqual(ext('a/_SUCCESS'), '(none)');
});

test('small files, partitions and prefixes', () => {
  const objs = [];
  for (let i = 0; i < 100; i++) objs.push({ Key: `silver/t/dt=2026-05-0${i % 5}/part-${i}.parquet`, Size: 0.5 * MB, LastModified: '2026-05-30T00:00:00Z' });
  objs.push({ Key: 'raw/big.csv', Size: 900 * MB, LastModified: '2025-01-01T00:00:00Z' });
  objs.push({ Key: 'raw/', Size: 0 });
  const a = analyze(objs, { now, minFilesForSmall: 10 });
  assert.strictEqual(a.totals.objects, 101);
  assert.strictEqual(a.totals.folderMarkers, 1);
  assert.strictEqual(a.byPrefix[0].name, 'raw/');
  assert.strictEqual(a.smallDirs.length, 5);
  assert.strictEqual(a.partitions[0].column, 'dt');
  assert.strictEqual(a.partitions[0].distinct, 5);
  assert.ok(a.recommendations.some((r) => r.code === 'S3-SMALL'));
  assert.strictEqual(a.largest[0].key, 'raw/big.csv');
  assert.ok(a.totals.monthlyCost > 0);
});

test('demo lake: lifecycle, format and small-file recommendations', () => {
  const a = analyze(demoObjects(now), { now });
  const codes = a.recommendations.map((r) => r.code);
  ['S3-SMALL', 'S3-LIFECYCLE', 'S3-ZERO', 'S3-FORMAT'].forEach((c) => assert.ok(codes.includes(c), c + ' in ' + codes));
  assert.ok(a.partitions.find((p) => p.column === 'hour'));
  assert.ok(a.byClass.find((c) => c.name === 'GLACIER'));
  assert.strictEqual(a.ages.length, 7);
  assert.ok(a.smallDirs[0].dir.startsWith('silver/events_enriched/dt='));
});

test('prefix-relative grouping', () => {
  const a = analyze([{ Key: 'lake/a/x.parquet', Size: 10 }, { Key: 'lake/b/y.parquet', Size: 20 }, { Key: 'lake/z.txt', Size: 1 }], { prefix: 'lake/', now });
  assert.deepStrictEqual(a.byPrefix.map((p) => p.name), ['b/', 'a/', '(root files)']);
});

run();
