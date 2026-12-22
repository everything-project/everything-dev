import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Direction guard (the ADR 0072 amendment's convention): standalone is the
 * consumer SDK — it may import its own directory, effect, zod, and the oRPC
 * client/server surface, and NOTHING else of the platform. It moves to
 * `every-remote` at the L1 split; undeclared edges would ride with it.
 */
const ALLOWED_PACKAGES = ["effect", "zod", /^@orpc\//, /^node:/];

const standaloneDir = fileURLToPath(new URL("../../src/standalone", import.meta.url));

const importsOf = (source: string): string[] =>
  [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1] ?? "");

describe("standalone direction guard", () => {
  it("imports nothing outside its directory, effect, zod, and @orpc", () => {
    const files = readdirSync(standaloneDir).filter((file) => file.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const source = readFileSync(join(standaloneDir, file), "utf8");
      for (const specifier of importsOf(source)) {
        if (specifier.startsWith(".")) continue;
        const allowed = ALLOWED_PACKAGES.some((pattern) =>
          typeof pattern === "string" ? specifier === pattern : pattern.test(specifier),
        );
        expect(allowed, `${file} imports "${specifier}"`).toBe(true);
      }
    }
  });
});
