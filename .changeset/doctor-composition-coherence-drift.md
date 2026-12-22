---
"everything-dev": minor
---

`bos doctor` joins local declared-version coherence into its drift wire: when the session runtime's plugin UIs resolve shared singletons at versions the serving core UI does not embed, doctor reports a `composition-coherence` drift finding (same reader the dev boot gate refuses on — `devUiCoherenceFailures`; doctor renders, it never resolves).
