---
"every-plugin": minor
"everything-dev": minor
---

Static slots flip default-on (plan 069 phase 1 step 3, the #1212 follow-up): every local backend slot (api, auth, plugins) now serves the built dist + health from the thin supervisor-spawned static server, with the workspace's builders as supervisor siblings.

- **Authored opt-out**: `dev: { mode: "full" }` on `app.api` / `app.auth` / `plugins.<id>` restores the full dev serve for that slot (the mode enum grows to `static | full`; authored opt-out outranks the `BOS_DEV_STATIC` gate, which still forces static explicitly).
- **No-watch stacks join the flip**: under `BOS_NO_WATCH` (regression/CI) the builders run one-shot (`rspack build`, `rsbuild build` — production-shape output per #1077) and a clean exit is completion, never a restart; folder-form plugin UIs add a `ui-static:<slot>` thin server serving the built UI dist on the ui port. The churn/regression harnesses therefore exercise static delivery end to end.
- **Slot readiness is the server's own `/health`**: the dist lands asynchronously and the host's plugin load retries — boot no longer blocks on the first build, and a workspace whose dist is missing serves health truthfully instead of wedging readiness.
- **Single spawn-list source**: the descriptor map is the one minting point for builder units — `bos dev` derives the supervised package list from it, and the planner's separate builder-key stubs are gone.
- Fleet gates cover both shapes: the ≤26-bar gate on the death-contract fixture, plus a new authored opt-out fixture (`death-contract-static`) proving `mode: "full"` opts exactly one slot out of the default.
