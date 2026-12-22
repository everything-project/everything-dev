---
"everything-dev": patch
---

`bos login`'s post-approval legs say which way they went (#1841): a failed account bind surfaces its error instead of vanishing (the login looked fine while publish preflight kept asking for an account), a login from a directory with no authored config says the account was not bound and names the fix, and a fresh child whose account was bound during the login says the gasless publish key needs a re-run — the approval page needs the account before you approve, so one trip cannot mint it for a project that had no account yet.
