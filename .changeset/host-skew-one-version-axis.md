---
"everything-dev": patch
---

The host release skew now compares one version axis. Host builds stamp the framework release version into the bundle's MF `buildInfo.buildVersion` (via `MF_BUILD_VERSION`, the same deploy-train contract children already get), so the boot skew gate sees same-release bytes as same-release instead of refusing them because the private `host` package's frozen version drifted from the release train. The skew remediation also names the stale-stamp class: when the bundle's version matches no published release, the fix is rebuilding the host dist with the stamp, not moving the image.
