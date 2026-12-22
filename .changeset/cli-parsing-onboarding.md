---
"everything-dev": patch
---

Identity-first onboarding and readable CLI failures.

- Repeatable literal flags parse: `bos init --overrides ui --overrides api` (and the single-flag form) accumulate into the array the contract declares — rc.50 refused every syntax (#1715).
- Parse failures print a one-line diagnostic naming the flag (with the expected choices) instead of a bare help dump; `--help` still prints full help (#1715).
- Contract validation failures render the schema issue paths instead of a flat "Input validation failed" (#1715).
- Bare `bos login` works on a fresh machine — the login site defaults to the platform root when no config exists yet; `--site` remains the override (#1720).
- `bos init` without `--account` ships the config unbound (deriving the account from the `bos login` session when one exists) instead of silently writing the parent's account; `bos status` surfaces the unbound state with the bind instruction, and a later `bos login` binds the approving wallet into the authored config (#1720).
