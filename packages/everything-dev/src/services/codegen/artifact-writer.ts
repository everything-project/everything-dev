import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** One write path for every generated artifact (#1459): mkdir the parent,
 * read-compare-write, ENOENT-tolerant. Returns true when the file's bytes
 * changed on disk — change detection is the incremental story's primitive,
 * and having exactly one implementation is what makes it trustworthy. */
export const writeArtifactIfChanged = (filePath: string, content: string): boolean => {
  try {
    if (readFileSync(filePath, "utf8") === content) return false;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
  }
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
  return true;
};
