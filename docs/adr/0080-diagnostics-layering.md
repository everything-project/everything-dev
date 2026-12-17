# 0080 — Diagnostics layering: readers, joins, surfaces

Date: 2026-12-17
Status: Accepted

Depends on: [ADR 0047](0047-one-committed-artifact.md) (bos.lock.json — the frozen composition doctor reads), [ADR 0034](0034-platform-release-manifest.md) (release records — the pointer doctor compares served state against), #1723 (the consolidation ticket), #1765 (the artifact/session drift this ADR's typegen rule closes).

## Context

Diagnosing a broken dev session spans five surfaces and many commands, and the surfaces duplicate their plumbing instead of sharing it. The inventory:

| Surface | Reads | Answers |
|---|---|---|
| `bos status` | authored config, installed framework versions vs npm | what release am I on; is the toolchain stale? |
| `bos ps` | the process registry (`pids.json`: pid, ports, roles, startedAt) | what is running, on which ports? |
| `bos logs` | the dev log wire | what did units last print? |
| `bos check` | authored config, lockfile, release manifest, MF compat | are the *static* artifacts coherent? |
| `bos compose status` | lockfile, `/.well-known/version`, composition map | does what is *served* match what is frozen? |
| `bos info` | `/.well-known/version`, watch wire, registry listing | is the *deployed* runtime converged? |
| `bos verify` | served bytes + SRI vs pins | are served bytes authentic? |
| `bos manifest --check`, `bos mf check` | release manifest / MF ranges | release-pin and federation coherence |
| `bos smoke --url` | a live origin in a real browser | does the document actually mount? |

The duplications are the design smell:

1. **Origin resolution is inconsistent.** `compose status` resolves only the authored `domain` (`https://<domain>`) — during a live dev session on `localhost:3000` it probes production and exits with one line. `smoke` takes an explicit `--url`; `info` discovers through registry listings. Nothing consults the process registry.
2. **The lockfile and composition map have three private readers.** `compose.ts` carries its own `readLockfile`/`readCompositionMap`; `types-gen.ts` reads the map its own way; `init.ts` writes it.
3. **The version wire is parsed three ways** — `compose.ts` (`fetchJson<VersionPayload>`), `info.ts` (its own `VersionWire` interface + normalizers), `promote-probe.ts` (its own fetch).
4. **Verdict vocabularies are scattered** — `composeStatusVerdict`, `info`'s fatal-status list, and the browser gate's passed/failed each decide health independently.

## Decision

**Diagnostics layer into four planes: raw sources, reader services, joins, surfaces. Each plane consumes only the plane below it, and every reader exists exactly once.**

1. **L0 — raw sources (exist as-is).** The process registry, `bos.lock.json`, `.bos/generated/composition-map.json`, the dev log wire, `/.well-known/version`, and the authored-config resolution.
2. **L1 — reader services (new; one each, in `src/services/diagnostics/`):**
   - `sessionState(projectDir)` — live session? units, pids, ports, roles, uptime, the host origin (wraps the process registry + liveness).
   - `resolveOrigin(projectDir, { url? })` — the single precedence rule: explicit `--url` → live session's host origin → authored domain. Every surface that probes an origin consumes this; none resolves its own.
   - `compositionArtifacts(projectDir)` — lock slots, composition-map routes, pointer digests (the one lockfile/map reader).
   - `servedState(origin)` — the version-wire fetch + normalized shape + drift verdict (the one wire reader; `info`'s normalizers fold in).
   - `recentUnitErrors(projectDir, { tail })` — per-unit recent errors/warnings (wraps the log wire).
3. **L2 — the join.** `doctorReport(projectDir, { browser? })` composes L1 into one report: session, composition slots, serving state + drift, origin map, recent errors, and — under `--browser` — the mount gate. The report is descriptive; its only red is a probe the caller asked for being unreachable. Doctor never re-implements a reader and never mutates state.
4. **L3 — surfaces (re-pointed, not rewritten):** `bos doctor` (new) renders the L2 join; `bos compose status` consumes `resolveOrigin` + `servedState` + `compositionArtifacts` (session-aware, prints the map); `bos info` and `promote-probe` consume `servedState`. **Gates stay gates**: `check`, `smoke`, `verify` keep their roles and exit semantics — doctor reports, it does not gate.

5. **The typegen rule (#1765).** Artifact generation never regresses the generated universe: when a plugin ui's manifest is unreachable (a builder mid-restart — the observed trigger), `types gen` merges with the previously generated artifacts for that plugin instead of regenerating a core-only tree, and says so in its output. `doctor` reports the drift class (generated route universe missing routes the composition map knows) so an agent reading one output sees both the symptom and the cause.

## Consequences

**Positive.**

- One origin rule, one lockfile reader, one wire parser, one verdict per concern — the inconsistency class (probe production while dev runs) is closed at the layer, not patched per command.
- `bos doctor` becomes the first thing any human or agent reads when something is red: slot table, origin map, health verdict, recent errors — one command.
- New diagnostic surfaces compose instead of duplicating: a future `bos dev` post-boot report is `doctorReport` at boot.

**Negative / accepted costs.**

- `info`'s hand-rolled wire normalizers migrate to `servedState`; until they do, `info` keeps its private copy (migration is part of this ADR's implementation, not follow-up debt).
- The process registry is local-state (per checkout), so doctor's session section is empty on a fresh checkout — correct, but consumers must treat "no session" as a state, not an error.
- The doctor report is a read-only join; it cannot prove what only a gate can (browser mount, byte authenticity) — those stay behind `--browser` and the gates themselves.
