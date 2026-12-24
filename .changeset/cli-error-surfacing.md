---
"everything-dev": patch
---

CLI errors name their remedy (#1900): input-validation failures list the offending fields instead of a bare "Input validation failed"; `bos install` fails fast with a remedy when the checkout has no package.json or claims local workspaces missing on disk; resolution warns about unsatisfiable local-workspace claims; and an un-installed checkout evaluating bos.app.ts in-process says so with the install pointer.
