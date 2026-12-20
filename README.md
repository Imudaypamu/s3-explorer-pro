# 🪣 S3 Explorer Pro

© 2026 Imudaypamu · Source: [github.com/Imudaypamu/s3-explorer-pro](https://github.com/Imudaypamu/s3-explorer-pro)

![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.85-007ACC?logo=visualstudiocode) ![AWS CLI v2](https://img.shields.io/badge/AWS%20CLI-v2-FF9900?logo=amazonaws) ![License](https://img.shields.io/badge/license-MIT-green) ![Dependencies](https://img.shields.io/badge/runtime%20deps-0-brightgreen)

**An S3 browser built for data engineers.** Browse buckets from the activity bar and preview objects (gzip is decompressed automatically) without leaving VS Code. Run a **bucket analytics dashboard** that finds Spark small-file hotspots, Hive partitions, stale data in expensive storage classes and row-based formats that should be Parquet.

---

## Features

### 🌲 Bucket tree
- Buckets → prefixes → objects, with size and storage class on every row. Pin favourite buckets and filter by regex.
- **Click to preview**: CSV, JSON, logs, SQL and Python open in an editor, and `.gz` files are decompressed. Parquet and images open with whatever viewer you have installed.
- Right-click to **Download** (files or whole prefixes), **Upload** files to any prefix, **Delete** (modal confirmation, plus typing the prefix for recursive deletes), **Copy S3 URI / HTTPS URL**, **Copy pre-signed URL** (15 minutes to 7 days) or **Open in AWS Console**.
- **Go to S3 URI…** jumps straight to `s3://bucket/path/`.

### 📊 Bucket and prefix analytics
| Panel | What you get |
|---|---|
| KPIs | Total size, object count, **estimated monthly storage cost**, small-file ratio, stale bytes, partition columns |
| Overview | Size by prefix, storage-class donut, **data-age histogram**, file-format table with average sizes |
| Small files | Directories where most files fall under the threshold (32 MB by default), with a suggested compacted file count |
| Partitions | Hive-style `key=value` columns with distinct counts and latest values |
| Largest objects | Top 50, with preview and copy actions |
| Recommendations | Small-file compaction, lifecycle rules (STANDARD → IA/Glacier IR with estimated savings), CSV/JSON → Parquet, high-cardinality or deep partitioning, non-splittable large gzip, `_SUCCESS` and zero-byte markers |

### 🧪 Demo mode
Run **`S3: Open Demo Analytics`** to explore a synthetic 400-day data lake (raw/bronze/silver/gold) without an AWS account.

## Requirements
- [AWS CLI v2](https://aws.amazon.com/cli/) on your PATH (or set `s3Explorer.cliPath`) and configured credentials. Nothing is stored by the extension.
- IAM: `s3:ListAllMyBuckets`, `s3:ListBucket`, `s3:GetObject`, plus `s3:PutObject` / `s3:DeleteObject` for upload and delete.

## Settings
| Setting | Default | Description |
|---|---|---|
| `s3Explorer.profile` / `s3Explorer.region` | `""` | Profile and region (empty = AWS_PROFILE / default chain) |
| `s3Explorer.cliPath` | `aws` | AWS CLI path |
| `s3Explorer.bucketFilter` | `""` | Regex filter for bucket names |
| `s3Explorer.pinnedBuckets` | `[]` | Pinned buckets |
| `s3Explorer.maxItemsPerLevel` | `1000` | Tree listing cap per level |
| `s3Explorer.previewMaxMB` | `25` | Confirm before previewing larger objects |
| `s3Explorer.analyticsMaxObjects` | `100000` | Analytics listing cap |
| `s3Explorer.smallFileMB` | `32` | Small-file threshold |
| `s3Explorer.demoMode` | `false` | Synthetic demo bucket |

## Notes
- Analytics only uses `ListObjectsV2` (LIST requests are about $0.005 per 1,000). It never reads object contents.
- Cost estimates use approximate us-east-1 list prices for storage only.

<!-- common:start -->
## Installation

**From a release (recommended)**

1. Download `s3-explorer-pro-x.y.z.vsix` from the [Releases](https://github.com/Imudaypamu/s3-explorer-pro/releases) page.
2. In VS Code, open the Extensions view → `⋯` menu → **Install from VSIX…** and pick the file.
   Or from a terminal: `code --install-extension s3-explorer-pro-1.0.0.vsix`

**From source**

```bash
git clone https://github.com/Imudaypamu/s3-explorer-pro.git
cd s3-explorer-pro
code .        # then press F5 to launch an Extension Development Host
```

The extension is written in plain JavaScript with **zero runtime dependencies**. There's no `npm install` and no build step.

## Development

| Task | Command |
|---|---|
| Run unit tests | `node test/run.js` (or `npm test`) |
| Debug the extension | Open the folder in VS Code and press **F5** |
| Build a `.vsix` | `npx @vscode/vsce package` |
| Publish to the Marketplace | `npx @vscode/vsce publish` (requires a publisher + PAT) |

Project layout:

```
extension.js      # activation, commands, providers
lib/              # analysis engine (unit-tested, no VS Code dependency) + webview helper
media/            # dashboard UI: app.js, ui.css and charts.js (self-contained SVG charts, no CDN)
samples/          # example inputs to try the extension instantly
test/             # zero-dependency unit tests
```

## Branching model

| Branch | Purpose |
|---|---|
| `main` | Stable, released code. Every commit is tagged and shippable. |
| `develop` | Integration branch. Feature branches merge here first. |
| `release` | Release staging: version bumps, changelog and final QA before merging into `main`. |

Workflow: `feature/*` → `develop` → `release` → `main` (tagged `vX.Y.Z`).

## License

[MIT](LICENSE) · © 2026 Imudaypamu · Source: [github.com/Imudaypamu/s3-explorer-pro](https://github.com/Imudaypamu/s3-explorer-pro)
<!-- common:end -->
