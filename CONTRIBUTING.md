# Contributing

Thanks for helping improve stuttometer-web, an unofficial companion to
[xdr0p/stuttometer](https://github.com/xdr0p/stuttometer).

## Local setup

Requires Node.js 20 or newer (22 recommended).

```bash
npm ci
npm run dev
```

## Checks

```bash
npm test
npm run lint
npm run build
```

Use `npm run format` before committing formatting changes.

## Guidelines

- Keep imported data local: no uploads, analytics, or remote fonts.
- Treat trace files as untrusted input: clamp numbers, cap cardinality, and
  surface warnings instead of silently dropping data.
- Preserve report schema v1.6, benchmark schema v1.5, and session bundle
  schema v1.1 compatibility, or document any change clearly.
- When redaction is enabled, exports must not leak process names, PIDs/TIDs,
  usernames, output directories, or filesystem paths.
- Keep keyboard and screen-reader behavior working in tables and modals.
- Do not attach private traces to issues or pull requests.
