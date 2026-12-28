---
"everything-dev": patch
---

`bos check` returns as the one verdict command (plan 125, #1893): seven legs — manifest refresh (regenerates types, writes bos.manifest.json), install drift, lock drift, composition integrity (the mf gate), published pins (the verify spine, skip-with-notice when unpublished), routes parity, and workspace typecheck — all reading bos.manifest.json, narrowed with `--leg`, exit 1 with a per-gate verdict. The four separate commands retire: `bos verify`, `bos mf check`, `bos typecheck`, and `bos types gen` (generation lives in the manifest-refresh leg; `types publish` survives until the registry move). The framework repo's root typecheck script re-points at `bos check --leg types`.
