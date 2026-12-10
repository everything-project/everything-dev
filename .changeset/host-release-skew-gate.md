---
"everything-dev": patch
---

Supervisor boot: gate the remote host-module load on release compatibility. Before evaluating the pinned host bundle, the supervisor compares the bundle's recorded build version (`metaData.buildInfo.buildVersion`) against the image's framework version and refuses the boot with a named `host release skew` error — both versions, the pin URL, and the fix — instead of crash-looping on an opaque npm export error deep in Module Federation. The load-failure remediation hint also now covers package-export and module-resolution skew markers, not just shared-dependency drift.
