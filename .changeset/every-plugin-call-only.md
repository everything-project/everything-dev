---
"every-plugin": minor
---

`every-plugin/client` gains `CallOnlyError` and `callOnlyInterceptor({ origin, key })`, an oRPC link interceptor for a client over another app's API. Errors the contract declares and the caller's own abort pass through unchanged. Transport failures reject with `CallOnlyError`, which names the target, the procedure and a reason (`unreachable`, `timeout`, `http` or `decode`) and keeps the original error as `cause`.
