---
"everything-dev": minor
---

Bootstrap output stops interleaving with the boot spinner (#1582, with #1628's capture/flush): secret-preflight findings group into one finding per slot (N unset secrets, names listed — a few lines instead of fourteen), handler-side prints move into `DevResult.notices` and render in `runDev` after the spinner stops (the pin-lag notice, the composition-audit lines, the rebuilt-orchestrator notice), and `--log-level info` swaps the clack spinner for static phase lines so nothing hides behind a collapsing line.
