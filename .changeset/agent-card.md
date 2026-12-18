---
"everything-dev": patch
---

Scaffolded child agent surfaces (llms.txt, skill.md) link the new A2A agent card at `/.well-known/agent-card.json` alongside the MCP discovery descriptor. The card itself is served by the host runtime (children inherit it through the pinned image).
