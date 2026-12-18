---
"docs-plugin": patch
---

`GET /docs/{slug}` gains `response_format: concise|detailed` (#1664, F12). Concise returns the doc's heading outline (fence-aware: code blocks never contribute headings, and an unclosed fence runs to EOF) and omits the raw body — roughly 1% of the tokens for a chapter-sized doc, so an agent reads the section list and fetches detailed only when it answers. Detailed remains byte-identical to the previous response; `doc.raw` is typed optional and the docs reader passes `response_format: "detailed"` explicitly with a render-side guard.
