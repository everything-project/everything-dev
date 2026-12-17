---
"everything-dev": patch
---

Born-green scaffolds: `bos init` output now typechecks and lints clean on first run, and ships no inherited identity.

- Fresh scaffolds pass `pnpm run typecheck` and `pnpm run lint` — the blank canvas grew a neutral signed-in nav menu, the neutral chrome no longer declares dead props/imports, the serializer emits biome-verbatim `bos.app.ts`, and the prune's barrel excision no longer leaves stray blank lines (#1717).
- Init scaffolds into a freshly created git repo again — the emptiness check ignores VCS metadata and OS noise (`.git`, `.gitignore`, `.DS_Store`, …) (#1718).
- The authored config is personalized correctly: every copied workspace is stamped local (an api override no longer stays silently remote), the child derives its title from its domain instead of inheriting the parent's, and the parent's description/testnet/staging no longer bleed in (#1719).
- `--no-install` still resolves the composition and writes `bos.lock.json` (in-process descriptor evaluation), so born-green holds regardless of the install step (#1719).
- Children no longer serve the parent's brand: the favicon/OG/webmanifest set is excluded from the copy and the `__root` head references are stripped; KEEP-OR-CUT.md carries the branding checklist (#1722).
