import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOS_PROCESS_REGISTRY_DIR = mkdtempSync(join(tmpdir(), "bos-registry-test-"));
