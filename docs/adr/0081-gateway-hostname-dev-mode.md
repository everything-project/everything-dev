# ADR 0081: Gateway-hostname dev mode — one port, service hostnames

Date: 2026-12-18
Status: Proposed (direction — not built)

## Context

The dev stack allocates one port per service: host 3000, api 3001, auth 3002, ui 3003,
plugins 3010+, stepping +100 per concurrent session ([ADR 0012](./0012-ports-as-scoped-resources.md)).
The allocator itself is sound — atomic block acquisition, kernel-trusted bind probes,
lease claims with PID-generation stamps — and it stays: the deploy smoke and container
paths need exactly that machinery for any socket they bind.

But the port-per-service shape carries costs the allocator cannot fix:

- **Port count scales with composition.** Every local plugin backend and plugin UI
  surface takes a slot; a rich app's dev session holds ten-plus sockets, and the
  plugin tail is exactly where the historic drift cascades lived (ADR 0012's context).
- **Dev URLs are a foreign shape.** Production addresses services by origin — the host
  routes per-tenant domains ([the tenancy tiers](../book/12-tenancy-and-direction.md)) —
  while dev addresses them by port. Cookie scoping, CORS, Module Federation remote
  URLs and auth callback URLs all straddle the two shapes, and every one is a
  dev/prod divergence the composition must paper over.
- **The allocation alternatives surveyed do not fit.** `port-for` (Python, sticky-number
  philosophy ADR 0012 removed), `re.port` (Linux nftables daemon — wrong platform),
  PortMapper/libplum/UPnP PortMapper (external NAT exposure — no router in a localhost
  path), and `portless` (the one relevant idea: stable named `.localhost` URLs instead
  of raw ports). Effect and Alchemy offer nothing here either — `@effect/platform` has
  no port service, and Alchemy's networking resources (Spectrum, Tunnels, zone routes)
  are cloud-side. The in-house `PortAllocator` remains the tool for any port that
  exists; the decision here is about how many ports exist.

The enabling fact: `.localhost` hostnames resolve to 127.0.0.1 natively in modern
browsers and OS resolvers — no `/etc/hosts`, no dnsmasq, no daemon. And the host is
already a multiplexing gateway in production; dev can simply reuse that role.

## Decision

The dev stack's direction is **one port, hostname-addressed services**:

1. **The host is the single local gateway.** A dev session binds one port; api, auth,
   ui and local plugin services are reached as hostnames under a configurable dev
   domain (default `localhost`): `api.localhost`, `auth.localhost`,
   `plugin-<id>.localhost`. The host routes by Host header — the same gateway role it
   plays in production per-tenant routing.
2. **Service URLs take production origin shape.** Runtime-config dev URLs are origins
   (`http://api.localhost:<port>`), not bare ports, making cookie domains, CORS
   origins, MF remote URLs and callback URLs dev/prod isomorphic.
3. **ADR 0012 is unchanged and still authoritative.** Any socket that exists — the
   gateway port itself, pinned per-service escape hatches (`--port`, `--api-port`, …),
   smoke and container boots — is allocated through the scoped lease machinery. What
   changes is the default *count* of sockets, not how each is claimed and released.
4. **Phased, opt-in until proven.** The gateway mode ships behind an explicit flag
   with port-per-service as the default; it becomes the default only when the
   integration surface (below) is green across the regression matrix.

This is a direction record, not an implementation report — the build is planned work.

## Consequences

- **The plugin-port cascade disappears by construction** — there are no plugin ports,
  so there is nothing to cascade; composition growth costs zero sockets.
- **Dev and production URLs converge in shape**, so the divergence-handling the
  composition does today (CORS matrices, cookie scoping, callback whitelisting) can
  shrink rather than grow.
- **An integration surface must be proven before the default flips:** WebSocket and
  HMR paths through the gateway; cookie scoping across subdomains of `localhost`
  (cookies do not domain-share on `localhost` the way they do on real zones — auth
  flows need this checked, cf. [ADR 0013](./0013-passkeys-bound-to-gateway-origin.md)'s
  origin binding); tooling that hardcodes port URLs (`bos ps`, doctor output, logs,
  tests, agent docs); and non-browser clients, which must send the Host header
  explicitly (`curl -H 'Host: …'` or resolved `*.localhost` names).
- **The surveyed libraries are explicitly rejected** — the sticky-number,
  nftables-daemon, and NAT-traversal families solve problems this platform does not
  have, and adopting one would strand the lease registry integration that makes
  adoption-or-kill, orphan watches and verified release work.
- **`BOS_NO_PERSIST_PORTS`, `--strict-ports`-style pinned-port semantics and the
  regression kill-sweep keep their meaning** under either mode, because they operate
  on the allocator, not on the layout.
