# stuttometer-web

[![CI](https://github.com/Mosky87/stuttometer-web/actions/workflows/ci.yml/badge.svg)](https://github.com/Mosky87/stuttometer-web/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Mosky87/stuttometer-web)](https://github.com/Mosky87/stuttometer-web/releases)
[![License: GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-blue.svg)](./LICENSE)

![stuttometer-web dashboard preview](./docs/screenshot.svg)

Unofficial web dashboard for exploring [Stuttometer](https://github.com/xdr0p/stuttometer)
reports, benchmarks and session bundles locally in your browser.

> **Unofficial project.** `stuttometer-web` is an independent project by
> Marco Moscato (Mosky87). It is not affiliated with or endorsed by the
> Stuttometer project or its maintainer. For the native Windows ETW
> diagnostic utility, see [xdr0p/stuttometer](https://github.com/xdr0p/stuttometer).

## What it does

1. **Trace analysis** — Import diagnostic reports (schema `v1.6`), session
   bundles (schema `v1.1`) or multi-line `.jsonl` streams exported from the
   native Windows Stuttometer app, via **Import Trace**, **Load Sample Trace**, or drag-and-drop. Imports ask whether to replace or add to the current session, validate and clamp untrusted values, cap file/report/timeline cardinality, and warn about schema differences, skipped JSONL lines, and truncation.
   Imported frame timelines populate the Session Summary benchmark KPIs,
   cadence metrics and culprit breakdown.
2. **Session analysis** — Full-session frametime chart (Ctrl+wheel zoom/pan, clickable
   stutter markers, distribution histogram, percentile curve), A/B session
   comparison with KPI deltas and overlaid charts, and advanced report
   filters (search, process, hypothesis, attribution, time range).
3. **CapFrameX / PresentMon CSV** — Import frametime CSV captures for
   KPI/chart/histogram analysis with derived spike reports (no ETW
   diagnosis in those files).
4. **Demo simulation** — Run a deterministic multi-scenario simulation in the
   browser to explore correlation scoring, severity filtering, cadence judder
   detection, transition salience suppression, audio glitch triggers, sound
   cues and the OSD toast preview. Demo data is synthetic; it is not ETW
   telemetry.

## What it does not do

- It does not access Event Tracing for Windows (ETW) and cannot capture live
  traces. Capture happens in the native Windows app.
- It does not require administrator privileges.
- It does not upload imported traces anywhere: parsing, analysis and exports
  happen locally in your browser. Settings are stored in `localStorage`; imported/sample sessions auto-save
  to IndexedDB for restore on startup (demo data is never persisted), and
  the app is installable/offline-capable as a PWA.
  Fonts are self-hosted and bundled; the app makes no third-party network requests.

Before sharing exported files, check them for paths or process names you do
not want to publish. The engine redacts common Windows, UNC and POSIX paths
in reports and bundles, and redacted exports also scrub process names, PIDs/TIDs, config target/output paths, and Markdown table injection, but you are still responsible for what you share.

## Features

- **Correlation and redaction engine** (`src/engine/`): multi-factor
  hypothesis scoring (duration severity, CPU core affinity, temporal
  proximity), deterministic PID/TID remapping, and Windows/UNC/POSIX path
  scrubbing while preserving driver modules and routine addresses.
- **Session benchmark and periodic trend detection**: average FPS, 1% low
  FPS (>= 100 frames), 0.1% low FPS (>= 1,000 frames), pause-frame filtering
  (>= 2000 ms), rolling cadence floors, transition suppression counters, and
  recurring periodic spike detection.
- **Interactive workspace**: sortable columns (`#`, `Target Process`,
  `Duration`, `Confidence`), `ArrowUp`/`ArrowDown` keyboard row navigation,
  inline SVG frame pacing sparkline in the report inspector, and modal keyboard accessibility (`Escape` close, scroll lock, initial focus, focus trap, focus restoration), roving-tabindex table navigation (`ArrowUp`/`ArrowDown`/`Home`/`End`/`PageUp`/`PageDown`), and clear DEMO/SAMPLE/IMPORTED session badges.
- **Exports**:
  - Session chart and A/B comparison PNG screenshots (titled card with KPIs,
    dated filename, redaction-aware labels; generated locally, no upload)
  - Visual Stutter Card (2080x1170 PNG download and clipboard copy)
  - Frame Timeline CSV (RFC 4180 CRLF per-frame timeline)
  - Session Benchmark (Markdown summary copy and schema `v1.5` JSON export)
  - Full Session Bundle (schema `v1.1` JSON with config snapshot, benchmark
    summary and all reports, with optional redaction)

## Schema compatibility

| Artifact          | Schema                              |
| ----------------- | ----------------------------------- |
| Diagnostic report | `v1.6`                              |
| Session benchmark | `v1.5`                              |
| Session bundle    | `v1.1`                              |
| Session stream    | `.jsonl` (`stutto_session_*.jsonl`) |
| Frametime CSV     | CapFrameX / PresentMon `.csv`       |

## Local development

Requires Node.js 20 or newer (22 recommended, see `.nvmrc`).

```bash
npm ci
npm run dev
```

The application serves on `http://localhost:3000`.

### Tests and checks

```bash
npm test        # Vitest engine + component tests
npm run lint    # tsc + ESLint + Prettier check
npm run build   # type-check + production bundle in dist/
```

### Deployment

The production build defaults to the GitHub Pages project path
`/stuttometer-web/`. Override it when deploying to a root domain:

```bash
VITE_BASE=/ npm run build
```

## Contributing and security

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [SECURITY.md](./SECURITY.md).

## Relationship to Stuttometer

This dashboard was originally developed as
[xdr0p/stuttometer PR #12](https://github.com/xdr0p/stuttometer/pull/12).
The maintainer closed the PR without merging to keep the main repository
focused on the native C++ Windows app, and suggested hosting the web work as
a separate repository. This repository is that separate home.

Stuttometer, its diagnostic concepts, report schemas and terminology come
from [xdr0p/stuttometer](https://github.com/xdr0p/stuttometer) by xdr0p.
See [NOTICE.md](./NOTICE.md).

## License

GPL-3.0-only. See [LICENSE](./LICENSE).
