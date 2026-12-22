---
"everything-dev": patch
---

`bos doctor` — the one diagnostic read — and a session-aware `bos compose status` (ADR 0080).

- **`bos doctor`** joins what already exists into one report: the live dev session (pid, uptime, unit/ports table), the composition identity and slot parity (lockfile vs served pointer), the resolved origin with its source (`explicit`/`session`/`authored`), recent per-unit errors off the log wire, and the artifact-drift finding (a route tree composing fewer routes than the composition map carries — the core-only regeneration signature, #1765). `--browser` also runs the mount gate against the resolved origin (#1726's doctor home). Read-only: doctor reports, gates gate.
- **`bos compose status` is session-aware**: the target resolves explicit `--url` → live dev session's host origin → authored domain — it no longer probes production while a dev session runs on localhost, and it prints the composed route map alongside slot parity.
- **Layering (ADR 0080)**: the diagnostic plumbing consolidates into reader services under `services/diagnostics/` — session state, the origin rule, composition artifacts, served state, unit errors — so `compose status`, `doctor`, and future surfaces consume shared readers instead of private copies. `bos info` and `promote-probe` keep their private wire parsing for now (migration noted in the ADR).
- `resolveDevLatestFile` no longer throws on a project that never ran dev (missing logs dir read as "no logs").
