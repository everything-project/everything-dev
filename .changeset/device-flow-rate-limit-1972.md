---
"everything-dev": patch
---

Device-flow login no longer locks the operator out (#1972). The device-authorization plugin's own rule capped the approval page's code lookup at 5 requests per 30-minute code lifetime — and on deployments where no client IP resolves (Fly), that was one shared bucket for everyone, so a handful of approval-page reloads turned every `bos login` into "Too many requests". The auth plugin now applies per-action budgets via better-auth `customRules`: code generation (10/min), token polling (60/min), approval-page loads (20/min), approve/deny (10/min). The CLI's poll loop surfaces a 429 with the server's retry window ("approval rate-limited — retrying in Ns") instead of failing silently, and a rate-limited code generation names the wait instead of a generic failure.
