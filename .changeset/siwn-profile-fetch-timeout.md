---
"better-near-auth": patch
---

SIWN sign-in no longer hangs when the NEAR social-profile lookup stalls. `defaultGetProfile` bounds both of its fetches (the fastnear KV read and the near.social fallback) with a 5s abort timeout and falls back to a null profile instead of blocking the verify route indefinitely. The gas-key route tests mock the profile module like the other SIWN suites, so the suite no longer makes real network calls — this removes the intermittent 30s timeouts that flaked the `better-near-auth tests` CI job.
