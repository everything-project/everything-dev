---
"everything-dev": patch
---

Browser-plane events are tagged `browser` instead of `dev` on the `bos dev` log wire: the console tail, `bos logs --service browser`, and the session log now separate browser errors from orchestrator output, and each event carries the page `url` alongside its `browser` kind. The injected capture script forwards `console.warn` (message-level) so browser warnings reach the terminal at the default log level, the error feed attaches for remote-host sessions, and the file copy renders the browser tag once, without color.
