/* S3 Explorer Pro: bucket analytics dashboard */
(function () {
  const { h, clear, fmt, post, on, badge, hero, btn, kpis, card, empty, table, findingsList } = UI;
  const app = document.getElementById('app');
  let d = null;
  const money = (v) => '$' + fmt.num(v || 0, v < 100 ? 2 : 0);
  const pct = (v) => (v * 100).toFixed(v < 0.1 ? 1 : 0) + '%';

  on('loading', (x) => { if (!d) { clear(app); app.appendChild(h('div', { class: 'boot' }, h('span', { class: 'spinner' }), h('div', { class: 'mt-8' }, `Listing s3://${x.bucket}/${x.prefix}…`))); } });
  on('failed', (e) => { clear(app); app.appendChild(card(null, empty('⚠', e.code || 'Error', `${e.message} ${e.hint || ''}`, btn('Retry', () => post('rescan'))))); });
  on('analytics', (x) => { d = x; render(); });

  function render() {
    clear(app);
    const t = d.totals;
    app.appendChild(hero({
      icon: '🪣', title: `s3://${d.bucket}/${d.prefix}`,
      subtitle: `${fmt.num(t.objects)} objects · ${fmt.bytes(t.bytes)} · analyzed ${new Date(d.at).toLocaleTimeString()}${d.truncated ? ' · listing truncated (raise s3Explorer.analyticsMaxObjects)' : ''}`,
      meta: d.demo ? [badge('info', 'Demo data')] : [],
      actions: [btn('⟳ Rescan', () => post('rescan')), btn('Open in console ↗', () => post('console', {}))]
    }));
    app.appendChild(kpis([
      { label: 'Total size', value: fmt.bytes(t.bytes), foot: `${fmt.num(t.objects)} objects · avg ${fmt.bytes(t.avgSize)}` },
      { label: 'Est. storage cost', value: money(t.monthlyCost) + '/mo', foot: 'list price, storage only' },
      { label: 'Small files', value: pct(t.smallFileRatio), status: t.smallFileRatio > 0.5 ? 'serious' : t.smallFileRatio > 0.2 ? 'warning' : 'good', foot: `${fmt.num(t.smallFiles)} files under the small-file threshold` },
      { label: 'Not modified 6+ months', value: fmt.bytes(t.staleBytes), status: t.bytes && t.staleBytes / t.bytes > 0.5 ? 'warning' : '', foot: `${fmt.bytes(t.standardStale)} 90+ days old in STANDARD` },
      { label: 'Partition columns', value: String(d.partitions.length), foot: d.partitions.map((p) => p.column).join(', ') || 'no Hive-style partitions' },
      { label: 'Recommendations', value: String(d.recommendations.length), status: d.recommendations.some((r) => r.severity === 'serious') ? 'serious' : d.recommendations.length ? 'warning' : 'good', foot: 'cost & performance' }
    ]));
    const host = h('div'); app.appendChild(host);
    UI.tabs(host, [
      { id: 'overview', label: 'Overview', render: renderOverview },
      { id: 'recs', label: 'Recommendations', count: d.recommendations.length, render: (el) => el.appendChild(card(null, findingsList(d.recommendations, { emptyTitle: 'Looks well organized', emptyText: 'No cost or layout problems detected.' }), { span: 12 })) },
      { id: 'small', label: 'Small files', count: d.smallDirs.length, render: renderSmall },
      { id: 'partitions', label: 'Partitions', count: d.partitions.length, render: renderPartitions },
      { id: 'largest', label: 'Largest objects', render: renderLargest }
    ], { key: 's3' });
  }

  function renderOverview(el) {
    const grid = h('div', { class: 'grid' }); el.appendChild(grid);
    grid.appendChild(card('Size by prefix', Charts.hbars(d.byPrefix.slice(0, 15).map((p) => ({ label: p.name, value: p.bytes, meta: p.objects })), { fmt: fmt.bytes, onClick: (p) => post('console', { prefix: d.prefix + (p.label.endsWith('/') ? p.label : '') }) }), { span: 6 }));
    grid.appendChild(card('Storage classes', Charts.donut(d.byClass.map((c) => ({ label: c.name, value: c.bytes })), { fmt: fmt.bytes }), { span: 6 }));
    grid.appendChild(card('Data age (last modified)', Charts.columns({ categories: d.ages.map((a) => a.label), series: [{ name: 'Bytes', values: d.ages.map((a) => a.bytes) }] }, { fmt: fmt.bytes, height: 220 }), { span: 6 }));
    grid.appendChild(card('File formats', table(d.byExt, [
      { key: 'name', label: 'Format' }, { key: 'objects', label: 'Objects', num: true, fmt: (v) => fmt.num(v) },
      { key: 'bytes', label: 'Size', num: true, fmt: fmt.bytes, bar: { color: 'var(--s2)' } },
      { key: 'avg', label: 'Avg size', num: true, sortValue: (r) => r.bytes / r.objects, render: (r) => fmt.bytes(r.bytes / r.objects) }
    ], { search: false, sort: { key: 'bytes', dir: 'desc' } }), { span: 6 }));
  }

  function renderSmall(el) {
    el.appendChild(h('p', { class: 'muted' }, 'Directories with 20+ files whose average size is below the small-file threshold (s3Explorer.smallFileMB). Each file becomes a Spark task and an S3 GET; compacting to 128 MB–1 GB usually makes scans several times faster.'));
    el.appendChild(card(null, d.smallDirs.length ? table(d.smallDirs, [
      { key: 'dir', label: 'Directory', render: (r) => h('span', { class: 'mono' }, r.dir || '(root)') },
      { key: 'files', label: 'Files', num: true, fmt: (v) => fmt.num(v), bar: { color: 'var(--serious)' } },
      { key: 'avg', label: 'Avg size', num: true, fmt: fmt.bytes },
      { key: 'bytes', label: 'Total', num: true, fmt: fmt.bytes },
      { key: 'target', label: 'Suggested files', num: true, sortValue: (r) => r.bytes, render: (r) => String(Math.max(1, Math.ceil(r.bytes / (256 * 1024 * 1024)))) }
    ], { sort: { key: 'files', dir: 'desc' } }) : empty('✓', 'No small-file hotspots', ''), { span: 12 }));
  }

  function renderPartitions(el) {
    el.appendChild(card(null, d.partitions.length ? table(d.partitions, [
      { key: 'column', label: 'Partition column', render: (r) => h('strong', { class: 'mono' }, r.column) },
      { key: 'distinct', label: 'Distinct values', num: true, fmt: (v) => fmt.num(v), bar: { color: 'var(--s3)' } },
      { key: 'objects', label: 'Objects', num: true, fmt: (v) => fmt.num(v) },
      { key: 'bytes', label: 'Size', num: true, fmt: fmt.bytes },
      { key: 'sample', label: 'Latest values', sortable: false, render: (r) => h('span', { class: 'mono subtle' }, r.sample.join(', ')) }
    ], { search: false }) : empty('∅', 'No Hive-style partitions', 'No key=value path segments found under this prefix.'), { span: 12 }));
  }

  function renderLargest(el) {
    el.appendChild(card(null, table(d.largest, [
      { key: 'key', label: 'Key', render: (r) => h('span', { class: 'mono' }, r.key) },
      { key: 'size', label: 'Size', num: true, fmt: fmt.bytes, bar: { color: 'var(--s1)' } },
      { key: 'storageClass', label: 'Class' },
      { key: 'lastModified', label: 'Modified', fmt: (v) => (v ? new Date(v).toLocaleDateString() : '–') },
      { key: 'x', label: '', sortable: false, render: (r) => h('span', { class: 'row', style: { gap: '6px' } }, btn('Preview', () => post('previewKey', { key: r.key, size: r.size })), btn('Copy URI', () => post('copyUri', { key: r.key }))) }
    ], { sort: { key: 'size', dir: 'desc' } }), { span: 12 }));
  }

  post('ready');
})();
