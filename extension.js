'use strict';
const vscode = require('vscode');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { aws, describeError } = require('./lib/aws');
const { analyze, parseS3Uri, demoObjects } = require('./lib/analytics');
const { createPanel } = require('./lib/panel');

const SECTION = 's3Explorer';
const VIEW = 's3Explorer.analytics';
const cfg = () => vscode.workspace.getConfiguration(SECTION);
const isDemo = () => cfg().get('demoMode', false);
let ctx;

// ------------------------------------------------------------------ demo store
let demoStore = null;
function demo() {
  if (!demoStore) demoStore = { 'acme-datalake-prod': demoObjects(), 'acme-athena-results': Array.from({ length: 40 }, (_, i) => ({ Key: `queries/2026/12/${String(i).padStart(4, '0')}.csv`, Size: 2000 + i * 1500, LastModified: new Date(Date.now() - i * 3600e3).toISOString(), StorageClass: 'STANDARD' })) };
  return demoStore;
}

async function listBuckets() {
  if (isDemo()) return Object.keys(demo()).map((Name) => ({ Name, CreationDate: '2023-04-01T00:00:00Z' }));
  const r = await aws(SECTION, ['s3api', 'list-buckets']);
  return r.Buckets || [];
}

async function listLevel(bucket, prefix) {
  if (isDemo()) {
    const objs = (demo()[bucket] || []).filter((o) => o.Key.startsWith(prefix));
    const pre = new Set(); const files = [];
    objs.forEach((o) => { const rest = o.Key.slice(prefix.length); const i = rest.indexOf('/'); if (i >= 0) pre.add(prefix + rest.slice(0, i + 1)); else if (rest) files.push(o); });
    return { prefixes: [...pre].sort(), objects: files, truncated: false };
  }
  const max = cfg().get('maxItemsPerLevel', 1000);
  const r = await aws(SECTION, ['s3api', 'list-objects-v2', '--bucket', bucket, '--prefix', prefix, '--delimiter', '/', '--max-items', String(max)]);
  return { prefixes: (r.CommonPrefixes || []).map((p) => p.Prefix), objects: (r.Contents || []).filter((o) => o.Key !== prefix), truncated: !!r.NextToken };
}

async function listAll(bucket, prefix, progress) {
  if (isDemo()) return { objects: (demo()[bucket] || []).filter((o) => o.Key.startsWith(prefix)), truncated: false };
  const max = cfg().get('analyticsMaxObjects', 100000); const objects = []; let token;
  do {
    const args = ['s3api', 'list-objects-v2', '--bucket', bucket, '--prefix', prefix, '--page-size', '1000', '--max-items', String(Math.min(10000, max - objects.length))];
    if (token) args.push('--starting-token', token);
    const r = await aws(SECTION, args, { timeout: 300000 });
    objects.push(...(r.Contents || [])); token = r.NextToken;
    if (progress) progress.report({ message: `${objects.length.toLocaleString()} objects listed…` });
  } while (token && objects.length < max);
  return { objects, truncated: !!token };
}

// ------------------------------------------------------------------ tree
class Node extends vscode.TreeItem {
  constructor(kind, label, state, extra = {}) { super(label, state); this.kind = kind; Object.assign(this, extra); }
}
const sizeFmt = (b) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = +b || 0; while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; } return (i ? v.toFixed(1) : v) + ' ' + u[i]; };

class S3Tree {
  constructor() { this._em = new vscode.EventEmitter(); this.onDidChangeTreeData = this._em.event; }
  refresh(n) { this._em.fire(n); }
  getTreeItem(n) { return n; }
  async getChildren(n) {
    try {
      if (!n) {
        const pinned = cfg().get('pinnedBuckets', []);
        const buckets = await listBuckets();
        const filter = cfg().get('bucketFilter', '');
        const re = filter ? new RegExp(filter, 'i') : null;
        return buckets.filter((b) => !re || re.test(b.Name)).sort((a, b) => (pinned.includes(b.Name) ? -1 : 0) - (pinned.includes(a.Name) ? -1 : 0) || a.Name.localeCompare(b.Name)).map((b) => new Node('bucket', b.Name, vscode.TreeItemCollapsibleState.Collapsed, {
          bucket: b.Name, prefix: '', iconPath: new vscode.ThemeIcon(pinned.includes(b.Name) ? 'pinned' : 'database'), contextValue: 's3bucket', tooltip: `s3://${b.Name}\nCreated ${b.CreationDate || ''}`, description: isDemo() ? 'demo' : undefined
        }));
      }
      const { prefixes, objects, truncated } = await listLevel(n.bucket, n.prefix);
      const out = prefixes.map((p) => new Node('prefix', p.slice(n.prefix.length), vscode.TreeItemCollapsibleState.Collapsed, { bucket: n.bucket, prefix: p, iconPath: vscode.ThemeIcon.Folder, contextValue: 's3prefix', tooltip: `s3://${n.bucket}/${p}` }));
      objects.forEach((o) => out.push(new Node('object', o.Key.slice(n.prefix.length), vscode.TreeItemCollapsibleState.None, {
        bucket: n.bucket, key: o.Key, size: o.Size, resourceUri: vscode.Uri.parse(`s3preview:/${o.Key.split('/').pop()}`), iconPath: vscode.ThemeIcon.File, contextValue: 's3object',
        description: `${sizeFmt(o.Size)}${o.StorageClass && o.StorageClass !== 'STANDARD' ? ' · ' + o.StorageClass : ''}`,
        tooltip: `s3://${n.bucket}/${o.Key}\n${sizeFmt(o.Size)} · ${o.StorageClass || 'STANDARD'}\nModified ${o.LastModified}`,
        command: { command: 's3Explorer.preview', title: 'Preview', arguments: [{ kind: 'object', bucket: n.bucket, key: o.Key, size: o.Size }] }
      })));
      if (truncated) out.push(new Node('info', `Showing first ${cfg().get('maxItemsPerLevel', 1000)} items`, vscode.TreeItemCollapsibleState.None, { iconPath: new vscode.ThemeIcon('info'), description: 'raise s3Explorer.maxItemsPerLevel' }));
      if (!out.length) out.push(new Node('info', '(empty)', vscode.TreeItemCollapsibleState.None));
      return out;
    } catch (e) {
      const d = describeError(e);
      return [new Node('error', d.message, vscode.TreeItemCollapsibleState.None, { iconPath: new vscode.ThemeIcon('error'), tooltip: `${d.code}: ${d.message}\n${d.hint}`, description: d.code }),
        new Node('info', 'Try demo mode', vscode.TreeItemCollapsibleState.None, { iconPath: new vscode.ThemeIcon('beaker'), command: { command: 's3Explorer.toggleDemo', title: 'Demo' } })];
    }
  }
}

// ------------------------------------------------------------------ actions
const uriOf = (n) => `s3://${n.bucket}/${n.key || n.prefix || ''}`;
async function cp(src, dst, extra = []) {
  if (isDemo()) throw new Error('Not available in demo mode (no real bucket).');
  await aws(SECTION, ['s3', 'cp', src, dst, '--only-show-errors', ...extra], { json: false, timeout: 1800000 });
}

async function preview(n) {
  if (!n || !n.key) return;
  const limit = cfg().get('previewMaxMB', 25) * 1024 * 1024;
  if (n.size > limit) { const go = await vscode.window.showWarningMessage(`${n.key} is ${sizeFmt(n.size)} (limit ${sizeFmt(limit)}). Download anyway?`, 'Download'); if (go !== 'Download') return; }
  const dir = path.join(os.tmpdir(), 's3-explorer-pro', n.bucket, path.dirname(n.key));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, path.basename(n.key));
  if (isDemo()) fs.writeFileSync(file, `Demo object s3://${n.bucket}/${n.key}\nSize: ${sizeFmt(n.size)}\n\nEnable real AWS access (turn off s3Explorer.demoMode) to preview content.\n`);
  else await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Downloading ${path.basename(n.key)}…` }, () => cp(uriOf(n), file));
  const uri = vscode.Uri.file(file);
  if (/\.(parquet|avro|orc|xlsx|png|jpe?g|gif|svg|pdf)$/i.test(file)) await vscode.commands.executeCommand('vscode.open', uri, { preview: true });
  else if (/\.gz$/i.test(file)) {
    const zlib = require('zlib'); const out = file.replace(/\.gz$/i, '');
    fs.writeFileSync(out, zlib.gunzipSync(fs.readFileSync(file)).subarray(0, 20 * 1024 * 1024));
    await vscode.window.showTextDocument(vscode.Uri.file(out), { preview: true });
  } else await vscode.window.showTextDocument(uri, { preview: true });
}

async function download(n) {
  const target = n.key
    ? await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(os.homedir(), path.basename(n.key))) })
    : (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: 'Download here' }) || [])[0];
  if (!target) return;
  const dst = n.key ? target.fsPath : path.join(target.fsPath, (n.prefix || n.bucket).split('/').filter(Boolean).pop() || n.bucket);
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Downloading ${uriOf(n)}…` }, () => cp(uriOf(n), dst, n.key ? [] : ['--recursive']));
  vscode.window.showInformationMessage(`Downloaded to ${dst}`, 'Reveal').then((x) => x && vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(dst)));
}

async function upload(n, tree) {
  const files = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: `Upload to s3://${n.bucket}/${n.prefix || ''}` });
  if (!files || !files.length) return;
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Uploading ${files.length} file(s)…` }, async (p) => {
    for (const f of files) { p.report({ message: path.basename(f.fsPath) }); await cp(f.fsPath, `s3://${n.bucket}/${n.prefix || ''}${path.basename(f.fsPath)}`); }
  });
  tree.refresh(n);
}

async function remove(n, tree) {
  const what = uriOf(n); const recursive = !n.key;
  const ok = await vscode.window.showWarningMessage(`Delete ${what}${recursive ? ' and EVERYTHING under it' : ''}? This cannot be undone (unless versioning is enabled).`, { modal: true }, 'Delete');
  if (ok !== 'Delete') return;
  if (recursive) { const typed = await vscode.window.showInputBox({ prompt: `Type the prefix to confirm recursive delete`, placeHolder: n.prefix }); if (typed !== n.prefix) { vscode.window.showInformationMessage('Delete cancelled.'); return; } }
  if (isDemo()) throw new Error('Not available in demo mode.');
  await aws(SECTION, ['s3', 'rm', what, '--only-show-errors', ...(recursive ? ['--recursive'] : [])], { json: false, timeout: 1800000 });
  tree.refresh();
  vscode.window.showInformationMessage(`Deleted ${what}`);
}

async function presign(n) {
  const exp = await vscode.window.showQuickPick(['900', '3600', '43200', '604800'].map((s) => ({ label: s === '900' ? '15 minutes' : s === '3600' ? '1 hour' : s === '43200' ? '12 hours' : '7 days (max)', s })), { placeHolder: 'Link expiry' });
  if (!exp) return;
  const url = isDemo() ? `https://${n.bucket}.s3.amazonaws.com/${n.key}?X-Amz-Expires=${exp.s}&X-Amz-Signature=demo` : (await aws(SECTION, ['s3', 'presign', uriOf(n), '--expires-in', exp.s], { json: false })).trim();
  await vscode.env.clipboard.writeText(url);
  vscode.window.showInformationMessage(`Pre-signed URL copied (valid ${exp.label}).`);
}

async function analytics(n) {
  let bucket = n && n.bucket; let prefix = (n && n.prefix) || '';
  if (!bucket) {
    const v = await vscode.window.showInputBox({ prompt: 'Analyze which S3 location?', placeHolder: 's3://bucket/prefix/' });
    const p = v && parseS3Uri(v); if (!p) return; bucket = p.bucket; prefix = p.key;
  }
  const { panel, reused, post } = createPanel(ctx, { viewType: VIEW, title: `S3 · ${bucket}/${prefix}`, script: 'app.js', key: `${bucket}/${prefix}`, onMessage: async (m) => {
    const p = m.payload || {};
    if (m.type === 'ready' || m.type === 'rescan') await run();
    else if (m.type === 'copyUri') vscode.env.clipboard.writeText(`s3://${bucket}/${p.key}`);
    else if (m.type === 'previewKey') await preview({ bucket, key: p.key, size: p.size });
    else if (m.type === 'console') vscode.env.openExternal(vscode.Uri.parse(`https://s3.console.aws.amazon.com/s3/buckets/${bucket}?prefix=${encodeURIComponent(p.prefix ?? prefix)}`));
  } });
  async function run() {
    post('loading', { bucket, prefix });
    try {
      const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `Listing s3://${bucket}/${prefix}` }, (pr) => listAll(bucket, prefix, pr));
      post('analytics', { bucket, prefix, demo: isDemo(), at: Date.now(), ...analyze(r.objects, { prefix, truncated: r.truncated, smallFileMB: cfg().get('smallFileMB', 32) }) });
    } catch (e) { post('failed', describeError(e)); }
  }
  if (reused) run(); else panel.title = `S3 · ${bucket}/${prefix}`;
}

function activate(context) {
  ctx = context;
  const tree = new S3Tree();
  const view = vscode.window.createTreeView('s3Explorer.buckets', { treeDataProvider: tree, showCollapseAll: true });
  context.subscriptions.push(view);
  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, async (...a) => { try { await fn(...a); } catch (e) { const d = describeError(e); vscode.window.showErrorMessage(`S3: ${d.message}${d.hint ? ' - ' + d.hint : ''}`); } }));
  reg('s3Explorer.refresh', (n) => tree.refresh(n && n.kind !== 'object' ? n : undefined));
  reg('s3Explorer.preview', preview);
  reg('s3Explorer.download', download);
  reg('s3Explorer.upload', (n) => upload(n, tree));
  reg('s3Explorer.delete', (n) => remove(n, tree));
  reg('s3Explorer.copyUri', (n) => { vscode.env.clipboard.writeText(uriOf(n)); vscode.window.setStatusBarMessage(`Copied ${uriOf(n)}`, 2500); });
  reg('s3Explorer.copyHttpsUrl', (n) => vscode.env.clipboard.writeText(`https://${n.bucket}.s3.amazonaws.com/${encodeURI(n.key || n.prefix || '')}`));
  reg('s3Explorer.presign', presign);
  reg('s3Explorer.analytics', analytics);
  reg('s3Explorer.demoAnalytics', async () => { if (!isDemo()) await cfg().update('demoMode', true, vscode.ConfigurationTarget.Global); await analytics({ bucket: 'acme-datalake-prod', prefix: '' }); });
  reg('s3Explorer.openConsole', (n) => vscode.env.openExternal(vscode.Uri.parse(n && n.bucket ? `https://s3.console.aws.amazon.com/s3/buckets/${n.bucket}?prefix=${encodeURIComponent(n.prefix || (n.key ? n.key.slice(0, n.key.lastIndexOf('/') + 1) : ''))}` : 'https://s3.console.aws.amazon.com/s3/home')));
  reg('s3Explorer.pin', async (n) => { const p = new Set(cfg().get('pinnedBuckets', [])); p.has(n.bucket) ? p.delete(n.bucket) : p.add(n.bucket); await cfg().update('pinnedBuckets', [...p], vscode.ConfigurationTarget.Global); });
  reg('s3Explorer.toggleDemo', async () => { await cfg().update('demoMode', !isDemo(), vscode.ConfigurationTarget.Global); });
  reg('s3Explorer.goTo', async () => {
    const v = await vscode.window.showInputBox({ prompt: 'Open an S3 URI', placeHolder: 's3://bucket/path/to/object-or-prefix/' });
    const p = v && parseS3Uri(v); if (!p) return;
    if (!p.key || p.key.endsWith('/')) await analytics({ bucket: p.bucket, prefix: p.key }); else await preview({ bucket: p.bucket, key: p.key, size: 0 });
  });
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration(SECTION)) tree.refresh(); }));
}

function deactivate() {}
module.exports = { activate, deactivate };
