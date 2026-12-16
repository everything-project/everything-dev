---
title: Remixing a published runtime
description: The three actions — Use, Extend, Customize — as concrete commands and config, against any published runtime's registry record.
order: 15
tags:
  - book
---

# Remixing a published runtime

[Chapter 12](12-tenancy-and-direction.md) defines the action vocabulary for taking
home someone else's work: **Use**, **Extend**, **Customize**. This chapter makes each
one concrete — the command you run, the config it produces, and how to read a
registry record to fill in the arguments. Everything here works from the terminal;
there is no dedicated wizard surface. An agent (or you) projects a published record
into these shapes directly.

## Read the record first

Every published runtime has a registry record (`bos://account/gateway`) whose
manifest states what the actions need:

| Record field | Feeds |
|---|---|
| The record ref itself (`account/gateway`) | `--extends` for Use and Extend |
| The authored domain and account | the child identity for Extend |
| `starter` levels (`simple`, `advanced`) | `--level` for Extend |
| Composed plugins and their registry refs | the child's `plugins` block for Extend |
| A published source archive or repo | the `--from` ref for Customize |

If no source is published, Customize is unavailable — say so honestly and fall back
to Use or Extend, which never need the parent's source.

## Use — compose remotely

No source copy; your `bos.app.ts` points at the parent through `extends`:

```sh
bos init --extends <account>/<gateway> --no-interactive
```

## Extend — a child with your identity

Start from the parent, override what you need. The flags mirror the authored config
([chapter 3](03-configuration.md)):

```sh
bos init <domain> --extends <account>/<gateway> \
  --account <your-account> \
  --level simple|advanced \
  --plugins <key> … --compose <key> … --overrides <path> … \
  --no-interactive
```

Init writes the child's authored `bos.app.ts` for you. The shape it emits is the
same literal you would hand-write:

```ts
import { App } from "everything-dev/descriptor";

export default App({
  extends: "<account>/<gateway>",
  account: "<your-account>",
  domain: "<domain>",
  title: "<title>",
  starter: "simple", // or "advanced"
  plugins: {
    <key>: { extends: "<registry-ref>" },
  },
});
```

`level` maps to the `starter` field: `simple` strips authenticated and admin
surfaces; `advanced` keeps them. Excluded parent product routes are replaced by a
generated blank-canvas landing (`ui/src/routes/_public/index.tsx`) — replace it
freely; it is the floor, not the app.

## Customize — import the pinned source

Bring the parent's workspace source into your own repo, always previewed first:

```sh
bos import <workspace> --from <ref> --dry-run   # preview the conflict report
bos import <workspace> --from <ref> --yes       # real run
```

`--from` prefers the published source archive over a GitHub ref
([ADR 0030](../adr/0030-published-source-archives.md)). The dry-run output lists
every local edit that would conflict with the imported source — resolve or accept
them before dropping `--dry-run`.

## Check it

- `bos init --help` and `bos import --help` — the flag surfaces used here.
- `bos manifest` — the resolved record behind a `bos://` ref.
- Scaffold one and inspect it: `bos init myapp.everything.dev --extends <account>/<gateway> --no-interactive`, then read the generated `bos.app.ts`.

## Further reading

- [Chapter 12 — Tenancy and direction](12-tenancy-and-direction.md) — the vocabulary
  and the tenancy tiers.
- [Chapter 3 — Configuration](03-configuration.md) — authored config, `extends`, the
  lockfile.
- [ADR 0059](../adr/0059-host-surface-and-federated-capabilities.md) — the
  discover→manage journey these actions sit in.
- [ADR 0030](../adr/0030-published-source-archives.md) — published source archives
  and import preference.
