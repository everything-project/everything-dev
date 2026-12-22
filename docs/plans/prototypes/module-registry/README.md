# Prototype: the module registry — the wire tier, end to end

The running companion to [plan 126](../../126-module-registry.md). A host-free
Effect backend discovers, composes, and calls remote Effect modules published
to a registry — with typed errors, a database seam that follows the carrier,
and the trust chain enforced before first call.

```
pnpm install
pnpm start                # the transcript: six claims, each with evidence
pnpm typecheck
```

## The cast

| Piece | File | Production home |
|---|---|---|
| The demo registry | `src/registry/` | the FastKV `modules/` key family (ADR 0040 physics, ADR 0066 index) |
| The standalone SDK | `src/sdk/` (workspace pkg `@every/standalone`) | `every-plugin/standalone` → `every-remote` at L1 |
| The published modules | `src/modules/search`, `src/modules/vault` | authored with the ADR 0078 constructor |
| The generated packages | `src/generated/alice__*` | what `bos modules add` writes into `node_modules/@registry/*` |
| The consumer | `src/consumer/app.ts` | any Effect backend |

Name mapping: `@every/standalone` here ≙ `every-plugin/standalone` in the
plan; `sha256`-over-served-bytes ≙ SRI; the in-memory per-URL store ≙
PGlite/Postgres.

## The transcript's claims

1. **Host-free composition** — the consumer imports `@every/standalone` and
   the generated `@registry/*` packages, never a host. `compose()` fetches
   the record (digest-verified over the served bytes), gates compat, checks
   the served contract hash, spawns the program-tier module, and returns a
   `Layer` + tags. `yield* Search` / `yield* Vault` are indistinguishable
   from local services.
2. **Typed errors across the wire** — the vault's contract declares
   `KEY_NOT_FOUND`; the lift converts the ORPC code into a tagged error whose
   `_tag` is the code, so `Effect.catchTag("KEY_NOT_FOUND", …)` recovers it
   typed at the call site.
3. **The database seam** — the vault requires `Database` in R; each program
   placement is handed a URL by the runner (default convention vs
   `consumer-pool://vault_schema`). The same module code, the same tag
   coordinate, two isolated stores — the URL origin moved to composition,
   exactly the `bind:` seam ADR 0078 records.
4. **The trust chain** — tampered served bytes fail the manifest's digest pin;
   a host serving a different contract fails the record's `contractHash`
   check. Both refuse before any parse or call.
5. **The compat gate** — a record requiring `effect ^5.0.0` refuses compose
   against the installed 4.1.4, naming both sides.
6. **The type surface** — every consumer call is typed from the generated
   packages' `.d.ts`; `pnpm typecheck` is the proof.

## Findings from building it

(recorded as the plan's Phase-1 evidence; appended as legs land)

- **One coordinate, one slot.** The tag's runtime identity is its registry
  coordinate (`alice/vault/Vault`, the Effect key string). Two placements of
  the same module in one Effect context therefore share a slot — the
  transcript runs the two placements as separate provided contexts. Multi-
  instance composition in one process wants instance-scoped tag ids
  (`alice/vault/Vault@bind:consumer-pool`) as an SDK feature; recorded for
  phase 2, not worked around here.
- **`Context.Service`'s function form is the whole `tagFor`.** Service keys
  are string-identified — the registry coordinate *is* the key string, so a
  generated stub is one line and cross-publisher collision is structurally
  impossible. `tag.key` is public, which is what lets compose verify the
  imported tag against the record's `provides`.
- **The dynamic tagged-error factory** (ORPC code → `Data.TaggedError` whose
  tag is the code) gives `catchTag` fidelity without per-module error maps.
  The declared union still comes from the generated `.d.ts` — declared, not
  proven: a host that throws an undeclared code surfaces as the lifted tag
  anyway; the record's `contractHash` check is what keeps the host honest.
- **`RPCLink` takes `origin` + a path-typed `url`** (friction 3 in plan 118 —
  reconfirmed), and the `/rpc` mount strip is load-bearing (friction 4).
- **Program-tier spawn needs no framework**: `node --import tsx <entry>` with
  `MODULE_PORT`/`MODULE_DATABASE_URL` in env; the module's own `main` provides
  its declared database and serves. The SDK-side supervisor is spawn + health
  poll + SIGTERM; restart-with-backoff stays with phase 2 / plan 079's plane.

## Out of scope here

`requires` resolution across modules (the constructor in PR #1536 covers the
in-framework half), `x-feature` metering (plan 118's prototype proved the
wire), streaming (`eventIterator`), restart-with-backoff, real PGlite.
