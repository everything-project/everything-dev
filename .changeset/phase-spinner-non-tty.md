---
"everything-dev": patch
---

bos start / bos dev: suppress the spinner animation when stdout is not a TTY. Container and CI logs previously received every spinner frame as its own line (`◒ Preparing config◐ Preparing config◓…`); the phase now prints once per transition as a plain line, and the animated spinner only runs on a real terminal.
