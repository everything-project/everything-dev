<!-- markdownlint-disable MD014 -->
<!-- markdownlint-disable MD033 -->
<!-- markdownlint-disable MD041 -->
<!-- markdownlint-disable MD029 -->

<div align="center">

<h1 style="font-size: 4.25rem; font-weight: 800; line-height: 1; margin: 0;">everything.dev</h1>

</div>

The open runtime for composable apps — every capability is an independently deployable micro-service: plugins with their own UI and API, composed live over Module Federation, extended without forks, and published as signed, verifiable config.

everything.dev is the developer platform and experimental console of the **everything project** — the apps built on this runtime.

## What is everything.dev?

everything.dev is a **Module Federation runtime platform**:

- a shared **host** that boots from a published runtime config (authored in `bos.app.ts`, published on-chain to the FastKV registry)
- an **every-plugin** framework — oRPC contracts, Effect services, plugin manifests
- **NEAR as the authority and attestation layer** — accounts are namespaces, keys are scoped authorities, publishes are chain-attested and read-back-verified, spend is protocol-bounded ([ADR 0064](docs/adr/0064-nears-role-authority-attestation.md))
- **sign-in** via Better Auth + NEAR SIWN, with passkeys, API keys, and organizations — session glue on top of that layer
- a **CLI** (`bos`) for dev, builds, publishing, and deploys

Apps are composed at runtime: a child composition `extends` the base platform, overrides only what it changes (its UI, its plugins), and deploys its own instance — no forks, no host rebuilds.

## For builders

Five commands run the whole loop — spawn, compose, run, gate, ship:

| | |
|---|---|
| `bos init` | Create a minimal app that extends a published runtime |
| `bos plugin add <key>` | Compose a plugin — types regenerate, the delta prints |
| `bos dev` | Run the app locally |
| `bos check` | One gate: install drift, lock, manifest, federation |
| `bos deploy` | Build, publish, and ship — the deploy train |

Everything else is advanced — `bos --help` groups it under **Advanced**. The full inventory — commands, flags, defaults — is the [command reference](./docs/cli.md), generated from the CLI's own schemas (`pnpm run docs:gen`); environment variables are in the [environment reference](./docs/env-reference.md).

Scaffold your own app on the platform:

```bash
bos init your-app
cd your-app
bos login        # stamps your NEAR account into bos.app.ts
bos dev          # runs immediately — the app is the parent's, inherited
bos imports add  # own ui + api locally when you're ready to customize
```

`bos init` writes a delta-only `bos.app.ts` (name, extends, release, seed — nothing else), the workspace scaffolding, and runs the install. Identity is deferred: `bos login` stamps the account, and your first `bos deploy` derives the domain from it. Everything you don't own resolves from the parent at runtime.

## Documentation

Start at the [documentation map](./docs/README.md) — what this repository is and where every document lives.

- [The book](./docs/book/) — the manual: the model, authoring, running, publishing, and trusting a runtime
- [Architecture Decision Records](./docs/adr/) — the decision ledger: why the platform is the way it is
- [AGENTS.md](./AGENTS.md) — the operating guide for agents

The docs plugin publishes all of it at `/docs` on every runtime that composes it — the same markdown, compiled when the plugin builds.
## Local development

```bash
pnpm run setup   # install + toolchain prepare + generated types + a fast verify (idempotent)
pnpm run dev     # UI on http://localhost:3003, API on http://localhost:3001, Auth on http://localhost:3002
pnpm run test
```

No `.env`, Postgres or Docker: every local database is a persistent PGlite data dir under `.bos/db`. Start with `pnpm run setup` rather than a bare `pnpm install` — it also prepares the Effect toolchain (the patched `tsc` and `oxlint`) that `pnpm run typecheck` and `pnpm run lint` need, and it is a fast no-op on a healthy checkout.

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the contribution workflow and [AGENTS.md](./AGENTS.md) for the full operational guide.

## Deploy

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/everything-dev-template?referralCode=MuB_vg&utm_medium=integration&utm_source=template&utm_campaign=generic)

The Railway template deploys the everything.dev Docker image. You'll need to provide:

| Variable | Description | Example |
|----------|-------------|---------|
| `BOS_ACCOUNT` | The NEAR account that owns this app's published configuration on-chain — it signs `bos publish` transactions and namespaces the FastKV registry | `myapp.near` |
| `BOS_GATEWAY` | The core domain where this app is served — combined with `BOS_ACCOUNT`, it forms the registry lookup path `bos://<account>/<gateway>` | `myapp.com` |
| `BETTER_AUTH_SECRET` | Secret used for session encryption and key derivation — generate with `openssl rand -base64 32` | (random) |

## License

MIT
