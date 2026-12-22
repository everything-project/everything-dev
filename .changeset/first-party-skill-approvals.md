---
"everything-dev": patch
---

fix(everything-dev): fresh spawns pre-approve the platform's own agent skills (issue #1836). pnpm ≥12.11 gates dep-shipped agent skills behind `pnpm approve`, and a fresh `bos init` child printed the framework's own packages (`everything-dev`, `every-plugin`) in the mid-install `Agent skills awaiting approval` block — the scaffold now seeds a `permissions` block for them into `pnpm-workspace.yaml` (an explicit operator row, either way, is never flipped), so the first frozen install reads the policy instead of gating on the platform itself. The converge leg's disclosure moved to a post-init line that names exactly which third-party packages were approved (the catalog's GitHub-tarball pins among them) and keeps the `pnpm approve` remediation explicit when the leg could not run — instead of the approval state being invisible behind pnpm's install notice.
