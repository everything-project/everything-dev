---
"everything-dev": minor
---

`bos doctor` renders the composition verdict (ADR 0084) — the pilot of the one-record/one-walker model. New `services/composition/verdict.ts`: `RequirementCheck` (requirement · plane · holds/violated/skipped · subject · expected/actual · remediation), `CompositionVerdict`, and `checkComposition(depth, checkers)` — violations are data, a crashed checker is a `skipped` record that turns the verdict red. Doctor's coherence plane migrates off the drift wire onto the verdict (`composition` section in the result; drift keeps artifact-session findings only), the version-conflict and coherence relations report as structured checks with expected/actual and the realign command, and `docs/agents/guarantees.md` gains the **Declared-version coherence** row the requirement ids cite.
