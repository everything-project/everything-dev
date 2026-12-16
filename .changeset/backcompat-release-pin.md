---
"everything-dev": patch
---

Forced-remote resolution honors a release pin: set `BOS_RELEASE_PIN=<version>` and `--ui remote` / `--api remote` / `--auth remote` / `--remote-plugins` resolve from the immutable `versions/<v>.json` release record's remote map instead of the moving `latest` publish (issue #1668). Unlike the latest path, a pinned read fails loud on an absent record, a record without a remote map, or a registry read failure — a set pin never silently degrades to latest. The regression backcompat plane uses this seam: its stack env carries `BOS_RELEASE_PIN` from the committed `tests/regression/backcompat-pin.json`, and the backcompat gate (`backcompat-window.mjs`) now fails with exit 3 when the pin lags the released framework version or the record serves no remote map, so a stale fixture fails as an explicit "bump the pin" instead of oblique SSR-shape failures.
