The deploy console's secrets vault — sealed runtime secrets keyed by `(account, gateway, name)`, sealed at rest with the sealed-box cipher under a per-runtime KEK. Values are never echoed back — `list` shows names + set/missing status against the declared config only. Reserved names: `BOS_*` and `PORT` (the platform composes them into instance env).

```bash
bos secrets set AI_API_KEY      # hidden prompt → sealed into the vault
bos secrets set AI_API_KEY --value sk-...   # non-interactive
bos secrets list                # names + set/missing/undeclared, never values
bos secrets remove AI_API_KEY   # confirmation prompt (skip with --yes)
```
