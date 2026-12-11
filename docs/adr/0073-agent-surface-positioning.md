# 0073 — Agent-surface positioning — the platform is the substrate; the harness owns the loop

Date: 2026-12-11
Status: Accepted (issue [#1437](https://github.com/everything-project/everything-dev/issues/1437); narrows [#924](https://github.com/everything-project/everything-dev/issues/924), whose two recorded sub-decisions remain open there)

Depends on: ADR 0008 (manifest composition — the host owns the route graph, mounts are gates), ADR 0061 (secrets trust model — the per-session scoped key), [plan 080](../plans/080-tenant-loop.md) (the tenant loop), [plan 108](../plans/108-byo-agent.md) (the harness-owned journey), #927 (the stable agent surface), #925 (the approvals inbox).

## Context

The 2027 agent-platform comparison puts real pressure on the platform to grow
listeners, workflows, cloud filesystems, and actor runtimes — without a
decision record, that pressure becomes drift ([#924](https://github.com/everything-project/everything-dev/issues/924)'s
sprint record). The recorded direction ("we are deliberately not the agent
loop runtime") stood in contradiction to plans 091 and 092, which hosted a
loop in-platform: `plugins/agent-loop` landed 2026-12-03 (PR
[#1310](https://github.com/everything-project/everything-dev/pull/1310) —
engine on `effect/ai` 4.1.4, MCP meta-tools, detached turns, the `/agent-loop`
console UI) with the sandbox-workspace leg stacked on it (PR
[#1311](https://github.com/everything-project/everything-dev/pull/1311) —
provider seam + Docker workspace provider). The contradiction went live when
the mixed-generation stall left the rc.46 host serving a compose payload that
listed the `agent-loop` remote even though the recorded decision said the
platform ships none.

The decisive evidence came from the substrate spike itself: the hosted loop
ran **entirely over the platform's existing MCP surface** — `/api/mcp` with a
per-session scoped API key, no platform-side loop machinery required
([#1310](https://github.com/everything-project/everything-dev/pull/1310)).
The machine-client path is pinned by regression
(`tests/regression/http/mcp_api_key_test.go`: an `api_` key drives
`initialize`/`tools/list`, a wrong key is refused, a revoked key loses access
on the next call).

## Decision

**The platform is the substrate agents operate on; the harness owns the
loop.**

- **The platform ships no agent loop.** The loop belongs to the harness the
  user brings — T3 Code, OpenCode, Claude Code, Codex; vibestack for verified
  plugin code. `plugins/agent-loop` is removed: the plugin, its mounts
  (`bos.app.ts`), its dev overlay, and its release pins.
- **The platform owns the surface**: `/skill.md` as the universal brief,
  agent-drivable flags, and the stable MCP set (#927). **The app owns
  review**: proposals, the approvals inbox (#925).
- **Substrate inventory** — what we own: apps, data, config, authority
  (agent-connect), payments (gas keys / custody), audit (FastKV + manifests +
  SRI). What we are deliberately **not**: the agent loop runtime; a synthetic
  cloud POSIX filesystem (the repo is the filesystem); inbound event ingress
  is deferred until the outbox contract proves the seam.
- **Session/conversation separation** is a product principle: agent sessions
  are inspectable internals; user-facing surfaces are conversations, apps,
  and the inbox.
- **Plan 080 is unaffected** — the tenant loop's one-prompt contract stands;
  its loop runs harness-side. [Plan 108](../plans/108-byo-agent.md) owns the
  harness-owned journey (front door, headless economics, stalled-promotion
  guards).

## Consequences

- Plans 091 and 092 are marked superseded (the sandbox-workspace leg landed
  on [#1311](https://github.com/everything-project/everything-dev/pull/1311)
  and is superseded with it); #1316 and #1317 are closed as superseded; the
  removal deploy drops the plugin's pins and compose-payload entry.
- The MCP-sufficiency evidence is kept as the load-bearing finding: a full
  loop ran over `/api/mcp` with a per-session scoped key. The machine-client
  credential shape (scoped `api_` key, no cookie, no browser) is the stable
  contract harnesses code against — its regression test stays.
- [#924](https://github.com/everything-project/everything-dev/issues/924)
  narrows to its two sub-decisions: Decision A (`RelayerExplicitConfig` —
  keep and test, or deprecate with a window) and Decision B (approvals scope
  confirmation). The positioning above records its first checkbox.
- The composition shrinks by one plugin, one UI surface (`/agent-loop`), and
  the mixed-generation risk of serving a remote its own decision record
  disowned.
- A hosted loop re-enters only as a harness the user brings (plan 108's
  stage plane), never as platform machinery.
