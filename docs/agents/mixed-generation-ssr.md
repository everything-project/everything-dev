# Mixed-generation SSR poisoning

Two production error signatures that share one root cause: a host process
executing a **retired composition generation's** bytes against a **newer
generation's** coordinates. Seen on `dev.everything.near` (December 2026).

## The signatures

**1. Federated chunk 404 — `Unexpected token '<'`**

```text
Federated chunk execution failed.
chunk: static/js/async/iy.9b70a08e74_everything_dev_auth_plugin.js
resolved-from: remote-entry-fallback
remote-entry: .../versions/<NEW-DIR>/ssr/remoteEntry.server.<NEW-HASH>.js
preview: <!doctype html> ... <title>Not Found</
```

The chunk name hash belongs to the **previous build**; the entry URL belongs
to the **current pin**. The retired generation's eval'd webpack runtime
supplies the chunk-name map, while the module cache returns the new
generation's entry URL — `dirname(NEW)/OLD-CHUNK` 404s, the fetch returns the
CDN's HTML error page, and the eval crashes on `<`.

**2. `Cannot read properties of null (reading 'useContext')`** in
`renderToReadableStream`, with a componentStack spanning remote entries.

The same mixed state on the render path: a container initialized under one
generation's share scope executes inside another's — the shared `react`
resolves to null. The "Invalid hook call" family from
`host/src/services/federation/instance.ts` invariant 1, different symptom.

## Diagnosis

The CDN is almost never the problem — verify it anyway, because the check is
cheap and decisive:

1. Fetch the pin's version dir `mf-manifest.json` and the remote entry named
   in it. **Both exist and agree** (entry's chunk map matches the manifest's
   asset lists) → the bundle is fine; the state is in-process.
2. Compare the failing chunk hash against the manifest's asset lists. A hash
   the manifest never listed = a retired build's chunk.
3. Check `/.well-known/version`: `restartRequired` non-empty +
   `watch.lastOutcome: "swap-failed"` is the trigger pair — pins have moved
   ahead of the serving generation and the adopt loop is failing.
   `bos info <domain>` reads these signals in one command (published pointer
   digest beside the serving generation) and exits 1 exactly when the pair
   is present.

## Why the adopt loop cannot self-heal

Every `SnapshotWatch` pre-warm re-enters the poisoned state (the same
retired runtime answers the compose), so the adopt fails identically forever.
`restartRequired` escalates only **held** adopts to the reconciler — failing
adopts retry. A process restart is the only recovery.

## Prevention

- Prefer pin immutability: version dirs are content-addressed and complete;
  never chase "missing chunk" reports with republishes.
- The supervisor's host-module load now gates on release compatibility
  (`HostReleaseMismatch`) before evaluating foreign bytes — restart staleness fails
  loud with both versions instead of crash-looping.
- Alert on `/.well-known/version` → `restartRequired` non-empty or
  `watch.lastOutcome: "swap-failed"`. That is the early warning; the SSR
  errors arrive only when a request hits the poisoned path.
