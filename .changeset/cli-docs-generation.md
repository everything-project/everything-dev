---
"everything-dev": minor
---

"everything-dev#cli-reference" and the CLI inventory are now generated: `pnpm run docs:gen` renders `docs/cli.md`, the CLI-reference skill, and `docs/env-reference.md` from the same `cliCommandMeta` + option schemas `bos --help` renders from, and `docs:check` fails on stale or hand-edited generated docs. Curated deep dives live as per-command markdown in `packages/everything-dev/src/cli/notes/<key>.md`; the generator validates every flag used in their examples against the schemas and fails when prose enumerates flags. A new env registry (`services/env-registry.ts`) is the single home for `BOS_*` operator flags — it renders `.env.example`'s operator block (now including `BOS_IMAGE` and `BOS_IMAGE_DIGEST`), the environment reference, and a guard that fails `docs:check` on an unregistered `BOS_*` read. Child `llms.txt`/`skill.md` templates no longer advertise `/connect` or `/customize`.
