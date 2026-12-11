---
"everything-dev": minor
---

Publishing now writes each `app.<key>` and `plugins.<id>` entry as its own registry key, `apps/<account>/<gateway>/remotes/<path>.json`, in the same atomic write as the config. Entries are stored as authored, so an `extends` stays live, and keys for remotes the publish drops are deleted. The hosted rollback writes them too, so a rollback doesn't leave them stale. An unchanged config still skips the transaction, so existing apps get keys on their next real publish. Each remote gets its own entry and history; the config stays the source of truth for what an app loads.
