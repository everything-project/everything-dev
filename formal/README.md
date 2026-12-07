# formal/ — the spec home

The TLA+ models of this repo's concurrency-critical subsystems, checked with
[everystate](https://github.com/mattzcarey/everystate). This directory is the
program's spec home (#1375's architecture, ratified by #1367); #1368 moves the
five pilot specs from `docs/plans/formal-verification/` here and gates them in
CI.

- The pilot's specs, results, and the **everystate quirks list every spec author
  needs** live in [`docs/plans/formal-verification/README.md`](../../docs/plans/formal-verification/README.md).
- One module per subsystem, a `.cfg` per design variant, the source-of-truth and
  every abstraction documented in the module header, the mapping table
  (spec action ↔ source line range) per ADR 0067.

## Specs in this directory

| Spec | Models | Verdict |
|---|---|---|
| [DevSession.tla](specs/DevSession.tla) | the dev-session lifecycle: processes, pid registry, orphans, kill (#1370) | **finding** — the shipped design's own claims check (3.1M states); two recorded hazards formalize #1275 |

## Re-running

```sh
npx everystate -config specs/DevSession.cfg specs/DevSession.tla -workers auto
#   shipped design (incremental childPids, watchers in the process group) —
#   TypeOK, RegistryHonest, NoTwoLiveSessionsClaimPort + OrphanReaped /
#   QuitCompletes liveness; passes
npx everystate -config specs/DevSessionChildPids.cfg specs/DevSession.tla -workers auto
#   RecordMode = "readygated" — the documented awaitRegistryEntry contract as
#   the write schedule; NonEmptyChildPidsMeansReady passes (fix direction)
npx everystate -config specs/DevSessionLeaky.cfg specs/DevSession.tla -workers auto
#   DetachWatchers = TRUE — the #1275 leak shape; OrphanReaped violated
#   (exit 13)
```

Exit 0 is a pass; a safety violation fails with the counterexample trace;
"Temporal properties were violated" is a liveness violation (exit 13).
