---
"everything-dev": minor
---

`everything-dev/registry` exports `resolveRegistryKey`, which turns a plugin's registry key, `<namespace>/<account>/<gateway>/plugins/<id>`, into the pinned version's entry URL. It reads the app's published config through the existing extends walk and checks the version manifest against the on-chain digest with the same verifier the host uses. Pass the result's `entryUrl` as a plugin's `remote`. `parseRegistryKey` joins the registry key model for the text form.
