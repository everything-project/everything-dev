Own workspaces locally — the one extension verb. Each named workspace (defaults: **ui** and **api**) copies the upstream subtree, three-way merges with snapshot-baselined classification, claims it in the authored config (`app.<ws>.development: local:<ws>`), registers the workspace glob, brings the root scaffold files only-if-absent, and extends the root scripts. Sources: a GitHub repo, a local directory, a `bos://` published runtime, or (default) the authored config's extends chain. Chain-resolved sources walk outward to the nearest ancestor above the authored config declaring the workspace; when the ancestor publishes source archives (`publish.sourcePublish`, ADR 0030) the import byte-sources from the pinned, SRI-verified archive. Diverging migration chains are reconciled; unresolvable conflicts hold the chain and gate the run (exit 1) unless `--yes`. One install + one types pass covers the whole run.

```bash
bos imports add                                           # own ui + api through the extends chain
bos imports add ui --dry-run                              # preview the conflict report
bos imports add plugins/auth --from bos://base.near/base  # chain of a published runtime
bos imports add ui --from everything-project/everything-dev@v2.1.0 --yes
```
