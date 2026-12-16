---
"everything-dev": patch
---

Capability recipes stop detecting the pre-retirement `pluginPath("/login")` sign-in shape: the retirement release has shipped (rc.48/rc.49, following #1314's migration instructing `pluginPath` users to move to `to="/login"` + `bos upgrade`), so the transitional compatibility alternative in `LOGIN_PATH_MARKER` is dropped and the marker derives solely from `LOGIN_PATH` in the login contract.
