Assemble the hosting credentials the stage orchestrator signs with. Probes the provider CLIs (`flyctl`, `neon`), reports what is set on the environment, and prints a paste-ready env block; values are suppressed on non-interactive stdout.

```bash
bos stage credentials          # probe + report; prints the manual mint commands
bos stage credentials --mint   # also mint FLY_API_TOKEN and NEON_API_KEY
```
