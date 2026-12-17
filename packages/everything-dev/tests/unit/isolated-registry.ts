import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Keep FIRST: sets BOS_PROCESS_REGISTRY_DIR before any registry import can read (plan 120).
process.env.BOS_PROCESS_REGISTRY_DIR = mkdtempSync(join(tmpdir(), "bos-registry-test-"));
