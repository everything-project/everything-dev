import type { BosConfig } from "../../types";
import { openResolution } from "../resolution/session";
import { type CompositionLockfile, lockfileOf, writeLockfile } from "./schema";

/** Freeze the resolved composition into bos.lock.json (ADR 0047) when it deliberately changes: init's install leg, `bos plugin add`/`remove`, the deploy train's persist leg. Needs the framework resolvable (post-install); `resolved` feeds a session the caller already opened (init reuses the types-gen resolution instead of re-resolving). */
export async function freezeCompositionLock(
  configDir: string,
  resolved?: BosConfig,
): Promise<{ status: "written" | "skipped"; path?: string; reason?: string }> {
  const config = resolved ?? (await openResolution({ cwd: configDir }).catch(() => null))?.config;
  const gateway = config?.domain;
  if (!config || !gateway) {
    return { status: "skipped", reason: "resolution produced no config" };
  }
  let lock: CompositionLockfile;
  try {
    lock = lockfileOf({
      account: config.account,
      gateway,
      config,
      release: config.release ?? null,
    });
  } catch (error) {
    const issues = (error as { issues?: Array<{ message: string; path: Array<string | number> }> })
      .issues;
    const detail = issues
      ? issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
      : error instanceof Error
        ? error.message
        : String(error);
    return {
      status: "skipped",
      reason: `the resolved composition did not freeze (domain "${gateway}" must be a bare gateway hostname): ${detail}`,
    };
  }
  const result = await writeLockfile(lock, configDir);
  return { status: "written", path: result.path };
}
