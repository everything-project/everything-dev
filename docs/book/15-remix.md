---
title: Remixing a published runtime
description: The three actions (Use, Extend, Customize) as concrete commands and config, against any published runtime's registry record.
order: 15
tags:
  - book
---

# Remixing a published runtime

[Chapter 12](12-tenancy-and-direction.md) defines the action vocabulary for taking
home someone else's work: **Use**, **Extend**, **Customize**. This chapter makes each
one concrete: the command you run, the config it produces, and how to read a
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

If no source is published, Customize is unavailable; say so honestly and fall back
to Use or Extend, which never need the parent's source.

## Use: compose remotely

No source copy; your `bos.app.ts` points at the parent through `extends`:

```sh
bos init
```

## Extend: a child with your identity

Start from the parent, claim the workspaces you want to own, set your identity.
The authored descriptor is the same literal you would hand-write:

```ts
import { App } from "everything-dev/descriptor";

export default App({
  name: "<your-app>",
  extends: "<account>/<gateway>",
  account: "<your-account>", // stamped by `bos login`
  domain: "<your-domain>", // authored when you choose it; deploy derives one otherwise
  ui: { path: "ui" }, // stamped by `bos imports add ui`
});
```

The loop: `bos init` writes the delta-only descriptor; `bos login` binds the
account; `bos imports add [workspaces…]` copies the upstream subtree, claims it
in the authored config, and brings the root scaffold. Everything you don't own
resolves from the parent at runtime.

## Customize: import the pinned source

`bos imports add` is the import verb — each named workspace (defaults: ui and
api) copies the upstream subtree, claims it in the authored config, and brings
the root scaffold; always preview first:

```sh
bos imports add ui --dry-run   # preview the conflict report
bos imports add ui --yes       # real run
```

`--from` prefers the published source archive over a GitHub ref
([ADR 0030](../adr/0030-published-source-archives.md)). The dry-run output lists
every local edit that would conflict with the imported source; resolve or accept
them before dropping `--dry-run`.

## Check it

- `bos init --help` and `bos imports add --help`: the flag surfaces used here.
- `bos manifest`: the resolved record behind a `bos://` ref.
- Scaffold one and inspect it: `bos init myapp && cd myapp && cat bos.app.ts`.

## Further reading

- [Chapter 12, tenancy and direction](12-tenancy-and-direction.md): the vocabulary
  and the tenancy tiers.
- [Chapter 3, configuration](03-configuration.md): authored config, `extends`, the
  lockfile.
- [ADR 0059](../adr/0059-host-surface-and-federated-capabilities.md): the
  discover→manage journey these actions sit in.
- [ADR 0030](../adr/0030-published-source-archives.md): published source archives
  and import preference.
