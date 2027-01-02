---
"everything-dev": patch
---

The deploy smoke's hydration gate hydrates the app's standard route (`/`) instead of a discovered plugin page (#1461 follow-up). The old selector picked the first public plugin route from the compose payload — today the ai plugin's `/chat` — so a deploy whose optional plugins run feature-degraded (unset secrets) could fail the gate on a route the composition never promised to serve in full. The gate still proves the client compose started and still matches the compose/facade failure signatures (the rc.49 blank-page and mixed-generation shapes); it just no longer bets on any one plugin's route. Plugin-page integrity remains covered by the compose-remotes gate (core ui entry + served manifests) and `bos check --leg composition`.
