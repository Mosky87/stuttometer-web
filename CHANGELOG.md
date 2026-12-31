# Changelog

## 0.3.1 - 2026-12-31

- Fix session chart after replacing a session: a stale zoom window no
  longer squeezes a shorter sample/import at the left edge, plain mouse
  wheel scrolls the page (Ctrl/Cmd+wheel zooms), and report markers are
  placed on the cumulative frame axis (trigger frame inside each imported
  timeline segment) instead of the wall-clock span between reports.
- Histogram axis now spans the bulk of the distribution (p1-p99.5) with
  labelled bounds instead of squashing normal frames against zero.
- Responsive fixes from real screenshots: DEMO/SAMPLE badges are never
  truncated, long process names get tooltips, lower-priority table columns
  hide on narrow viewports, and the header wraps cleanly.
- Export PNG screenshots of the session chart and the A/B comparison
  (titled card with KPIs and footer, dated filename, redaction-aware
  labels), alongside the existing report Stutter Card PNG.
- Simulated user-flow integration tests (sample trace, CapFrameX CSV
  import, A/B comparison, bundle export) in jsdom.

## 0.3.0 - 2026-12-31

- Session frametime chart: full-session canvas timeline with mouse-wheel
  zoom, drag pan, clickable stutter markers, frametime distribution
  histogram and percentile curve; min/max downsampling preserves spikes.
- A/B session comparison: load two sessions (Stuttometer bundle/report or
  CapFrameX/PresentMon CSV, or use the current session), KPI delta table
  with better/worse highlighting, and duration-normalized overlaid charts.
- Advanced report filters: text search, process, hypothesis, attribution
  and time-range filters with result counts; the report table virtualizes
  beyond 120 rows while keeping roving-tabindex keyboard navigation.
- CapFrameX and PresentMon CSV import: header-based format detection,
  frametime parsing, derived spike reports, clear warnings, and full
  KPI/chart/histogram analysis without ETW diagnosis.
- Import parsing runs in a Web Worker with progress and a main-thread
  fallback; modals are code-split with React.lazy.
- Session persistence: imported/sample sessions auto-save to IndexedDB and
  can be restored or discarded on startup; demo data is never persisted.
- PWA/offline: web app manifest, icons, and a production service worker
  caching the app shell under the GitHub Pages base path.

## 0.2.0 - 2026-12-31

- Strict trace import: clamped finite values, integer severity, schema-version
  warnings (report 1.6, benchmark 1.5, bundle 1.1), skipped-line and
  truncation counts, recovered judder/missed-vblank/secondary PID/TID fields,
  50 MB file limit, and distinct import error/warning notices.
- Explicit session semantics: replace/add choice on import and demo start,
  DEMO/SAMPLE/IMPORTED/MIXED badges, one-click sample trace, and target
  changes clear the previous session.
- Settings fixes: empty FPS floor derives the present threshold from display
  Hz, numeric fields can be temporarily emptied, native-only placebo settings
  are disabled with explanations, and UI scale scales root rem sizing.
- Complete redaction for process names, config snapshot target/output paths,
  benchmark summary, card filename, and Markdown escaping.
- Accessibility: modal initial focus and focus trap, Session Summary close
  button, roving tabindex table with Home/End/PageUp/PageDown.
- Quality and supply chain: ESLint flat config with React Hooks and jsx-a11y,
  Prettier, build type-check, Vitest + Testing Library component tests,
  updated GitHub Actions with permissions/timeouts, Dependabot, and CodeQL.
- Onboarding and privacy: Start Demo Simulation labeling, favicon, Open Graph
  metadata, README preview/badges, CONTRIBUTING/SECURITY/issue and PR
  templates, error boundary, self-hosted fonts, and a restrictive CSP.

## 0.1.0 - 2026-12-31

- Initial independent `stuttometer-web` repository, extracted from
  [xdr0p/stuttometer PR #12](https://github.com/xdr0p/stuttometer/pull/12)
  (commit `cf1b0f8`) after the maintainer closed it to keep the main
  repository focused on the native C++ Windows app.
- Import and explore Stuttometer reports (schema `v1.6`), session bundles
  (schema `v1.1`) and `.jsonl` streams locally in the browser.
- Demo simulation, session summary, periodic trend detection, and
  CSV / JSON / bundle / PNG card exports.
