---
"everything-dev": patch
---

Release-artifact polish: the starter-lock generator builds its six compositions two at a time instead of serially, cutting the release leg's lock generation from ~6-8 minutes to ~90 seconds; the template-tarball cache and the starter-lock cache move onto one release-artifact cache module (`~/.cache/everything-dev/templates/` — one root, one ref-keyed layout, one corrupt-entry-then-refetch semantic for both), with paths unchanged so warm caches stay valid; and the development loop chapter documents the cache and the session-tier `BOS_DEV_SERVER` stamp.
