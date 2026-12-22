# 108 — Bring your own agent: the harness-owned loop

Written 2026-12-10 against commit `2caf615d`. The personal-website arc: a user
copies a prompt, **their** agent (T3 Code, OpenCode, Claude, Codex, vibestack)
builds the app, and the platform publishes it, serves it, and gives them a link
and a domain. The platform owns the surface; the harness owns the loop.

Extends plan [080](./080-tenant-loop.md)'s tenant loop to harness-external
agents (the loop runs in the user's agent, not on the platform), and rides the
stage plane from plans [078](./078-silo-fly-spike.md) and
[079](./079-deployment-plane.md).

## Why this matters

The operator north star is one prompt: build me a personal website from
everything.dev. Everything the loop needs already exists — `/skill.md`, the MCP
set, `bos init` (recently hardened: #1379, #1450), `bos login`, `bos deploy`,
the stage plane — and vibestack already exercises it from outside
(`create-vibestack --target everything-dev`). What is missing is: the platform's
own storefront is broken (the stalled-promotion incident below), the in-repo
agent loop is being removed (#1437 — harnesses own the loop), and the seams
along the journey fail silently instead of loud. This plan is the umbrella that
turns the journey into ticketed, verifiable work.

## Decisions recorded (2026-12-10)

1. **The platform ships no agent loop** — #1437 executes the removal;
   harnesses own the loop, the platform owns the surface (`/skill.md`, the
   stable MCP set, agent-drivable flags), the app owns review. Evidence the
   surface suffices: PR #1310 ran a full loop over `/api/mcp` with a
   per-session scoped key.
2. **The default "get a link" tier is the stage plane on Fly Machines**
   (plans 078/079) — not Railway self-hosting (`docs/self-deploy.md` stays the
   power path), not the shared-host tenant tier. The universal image boots
   env-only; `bos stage deploy` is the link step.
3. **Stage machines are platform-funded for now**; user funds + automatic
   funding later (#1464, with #1252's sponsor ADR). The subsidy must not
   bypass the `wallet_underfunded` gate — it fills the buffer.
4. **The compose payload's core-facade gap fails loud** (#1460) — a 500 that
   pages someone beats a silently broken page that hides for days.
5. **The spawn-loop measurement runs manual-first** (#1441 comment) — one
   hand-run journey from a clean machine; its numbers also settle plan 078's
   remaining done-criteria. Scheduled automation follows the friction fixes.

## The journey

```
copy prompt (everything.dev/start, #1462)
  → agent reads /skill.md (five commands, #1441)
    → bos init                      scaffold from the published release
    → build the site                the agent's loop, in the user's harness
    → bos login                     one browser trip; custody env-creds for
                                    headless agents (#1287)
    → bos deploy                    publish + upload bundles (FastKV)
      → bos stage deploy            platform boots the composition on Fly →
                                    the URL
        → custom domain later       exact DNS records printed + verified
                                    (#1463, #1447)
```

Every step maps to shipped machinery; the gaps are the tickets.

## Phases

### Phase 0 — restore trust (the incident)

Production serves a mixed generation: host boot-frozen at rc.46 (263 commits
behind main, 2026-11-29) while CDN bundles updated underneath; the swap failed
and nothing noticed. Symptom: everything.dev/docs breaks at hydrate (see
evidence appendix). Guard tickets: #1460 (the compose invariant), #1461
(hydration smoke). Incident ticket: #1465.

### Phase 1 — subtract

#1437 (ready-for-agent): delete `plugins/agent-loop`, unmount composition and
dev overlay, close #1316/#1317, supersede plans 091/092. Cheap, specced, and it
shrinks the composition the incident ran on.

### Phase 2 — the front door

#1441: five commands, `/skill.md` as the universal brief, help grouped. #1462:
`/start` — copy-prompt + deeplinks, the minimal BYO-agent entry. Then the
manual-first spawn-loop measurement (one run, two verdicts: #1441's time-to-URL
and plan 078's stage-plane numbers); frictions filed as issues.

### Phase 3 — headless economics

#1287 phase 1 (custody env-var credentials) so AFK agents — vibestack remote
boxes, CI — can bootstrap without a browser. #1464: the subsidy in force now;
#1252's ADR decides the sponsor model and lease pricing for the user-funded
endgame.

> Amended 2026-12-22: the custody-env leg is superseded — the headless
> credential is the scoped publish delegate
> ([125](./125-deployment-economy-spike.md) §9.1), not env-var `wk_`
> credentials; 088 is superseded with it (#1287 closed).

### Phase 4 — UI polish (last; agents don't need it)

#1136 slice 4 (registry-driven discovery + the remix wizard), #1463 (DNS
records printed + verified), #1447 (`bos info <domain>` as the agent-readable
health surface).

### Background — de-monolithing (contributors, not users)

#1440 (the building-blocks split) and #1244 (the reconciler into the
deployments plugin, soft-blocked by #1233) proceed independently; neither gates
the journey.

## Relationship to existing plans

- **080 (tenant loop)** — this plan is its harness-external sibling: the same
  lifecycle, with the loop owned by the user's agent instead of platform
  machinery. 080's one-prompt contract and composition policy apply unchanged.
- **109 (prompt→app path)** — the entry-context counterpart: where this plan
  owns the journey and its economics, 109 owns what the agent loads at entry
  (AGENTS.md/intent slimming, the custody-first recipe, the A/B measurement).
  Its WS3 executes phase 3's custody leg (#1287); its WS4 design feeds the
  funding decisions here (#1464, #1252) — one sponsor model, not two.
- **078/079 (stage plane)** — the plane this journey rides as its default
  link step. The measurement in phase 2 produces 078's outstanding verdict
  evidence; #1464 funds its machines.
- **068 (spawn loop)** — phase 2's measurement is its evolution: clean machine,
  external harness, recorded time-to-URL.
- **093–100 (launch-readiness campaign)** — the campaign's rule is this plan's
  review lens too: tooling never quietly skips, silently drops, or lies. The
  incident in phase 0 is exactly the failure the campaign exists to prevent.

## Evidence appendix — the incident diagnosis (2026-12-10)

`https://everything.dev/.well-known/version`: `build.gitSha 3d6e104d`
(2026-11-29), `frameworkVersion 2.0.0-rc.46`, `watch.lastOutcome
"swap-failed"`, every slot in `restartRequired`; main is 263 commits ahead.

The live /docs payload: `manifests` carries 7 entries (six plugins + `ui`);
`remotes` carries only the six plugin remotes — no `ui` entry. The docs UI's
`@/ui` facade (`plugins/docs/ui/src/routes/_public/docs/index.tsx`) loads core
components via `remoteModule("ui", "components")`
(`packages/everything-dev/src/ui/remote.tsx`), which reads the payload's
`remotes` and throws. SSR renders because the server resolves exposes through
the compose session; only the client breaks — which is why the smoke gate (SSR
HTML only) stayed green for ~11 days. The rc.46 host predates the facade-era
`uiEntry` stamp (#1264/#1266) that current main has
(`host/src/services/ui-compose.ts`, `uiSources`).
