---
"everything-dev": minor
---

The front door (#1441): five commands lead, the spawn loop is measured, and the gate is born green.

- `bos --help` leads with the loop — `init → plugin add → dev → check → deploy` — one aligned line each; every other command is grouped under **Advanced**. Per-command help (`bos <command> --help`) names the loop for the five. The unknown-command error points at the loop.
- `bos init` freezes the resolved composition into `bos.lock.json` (ADR 0047) as the final phase of the install leg — a scaffold is **born green**: the first `bos check` passes without a manual `bos lock`. `--no-install` scaffolds skip the freeze and say so. `bos plugin add` / `bos plugin remove` re-freeze the lock after regenerating types, so compose → gate stays green; a skipped freeze surfaces as a loud notice (add) and `bos check` names the drift either way.
- `bos lock --check` and `bos check`'s lock gate compared serialized bytes that embed `resolvedAt` — a value `lockfileOf` stamps per call — so the documented CI drift gate could never pass a committed lockfile. The comparison now normalizes the wall clock on both sides (composition, not timestamp, is the identity), and an unparseable lockfile drifts loud with its own reason.
- `bos init --json` implies `--no-interactive` (prompts would corrupt machine-readable stdout) and prints the result (status, per-phase timings, composition) as the only stdout line — the machine-readable front door for harnesses.
- `bos init` refuses early instead of failing late: a path-shaped `domain` positional (`bos init /my/dir`) is rejected with the `--directory` hint before any fetch, and an existing non-empty target directory is refused outright — init scaffolds fresh, no more silent half-rewrites.
- `bos init`'s install leg resolves the composition once — post-install, the only place the TS authored config can load — and that single session feeds types, migrations, and the lockfile. The dead pre-install resolution pass is gone, and `generate types` now runs in-process through the same codegen `plugin add` uses instead of spawning the child CLI.
- Non-TTY output is clean: init's spinner prints one plain line per phase transition instead of animation frames (the `phaseSpinner` pattern PR #1446 introduced for `bos start`/`bos dev`).
- Config reloads see rewrites within one process: authored-descriptor reloads after a same-process rewrite evaluate the current source cache-free. `bos plugin add`'s regenerated artifacts (types, composition map, lockfile) now reflect the entry the same command wrote — previously they could resolve the boot-time config.
