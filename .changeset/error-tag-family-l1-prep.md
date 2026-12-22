---
"every-plugin": minor
"everything-dev": minor
---

BREAKING (everything-dev): the boot-plane federation functions `getFederationInstance`, `registerRemote`, and `loadRemoteModule` are removed from the package's public surface — the boot reconciles through the `ProcessFederation` service layer instead (direct imports break; the boot flow itself is unchanged).

The host's SSR composition now adopts the seam's `ComposeRemoteRuntime` (plan 124, L1) — the instance-ownership machinery (one instance per generation, provision at creation, the retire-purge, the scope finalizer) lives in `every-plugin/remote-runtime` and nowhere else; the host's `federation/instance.ts` is the wiring. `SharedProvision.buildSharedMap` returns the provision pair `{ shared, versions }` — the container-vs-process comparator's truth has one birthplace.

The verified-fetch failure plane gets its declared tag family (plan 124's error taxonomy). The spine's fetch hook now rejects with `VerifiedBytesError("integrity-mismatch" | "origin-unreachable")` instead of the bare `IntegrityMismatch`/`ProvenanceUnknown` (which ride along as the cause): a pin mismatch names the remedy ("the CDN copy changed; the config pin is the contract, republish or investigate"), an unreachable origin names the outage — an error still never becomes a Response body. `RemoteReconcileError` moves into the seam's error module (`every-plugin/remote-runtime`; re-exported from the old path) so the whole tagged family lives in one place, and `describeNodeError` renders the family — a node load failure surfaces its tag and remedy text instead of a bare cause string. `bos dev`'s preflight gains the `nodeLinker: hoisted` boot assert (C2): the linker posture is silently load-bearing for the shared-singleton resolution and MF's cwd-anchored requires, so an unset or non-hoisted value now fails the boot with the fix in the remediation.
