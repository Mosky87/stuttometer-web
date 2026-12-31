# Changelog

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
