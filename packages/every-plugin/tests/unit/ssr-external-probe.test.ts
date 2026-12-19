import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import {
  assertExternalizedNamesResolve,
  assertNoUiSingletonEmbed,
} from "../../src/build/ssr-external-probe";

const tmpRoot = join(import.meta.dirname, ".ssr-probe-fixture");

function chunk(rel: string, body: string): string {
  const file = join(tmpRoot, rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, body);
  return file;
}

afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe("assertNoUiSingletonEmbed", () => {
  it("passes a bundle whose chunks import react externally", () => {
    chunk("clean/index.js", 'const r = require("react"); module.exports = r.createElement;');
    expect(() => assertNoUiSingletonEmbed(join(tmpRoot, "clean"))).not.toThrow();
  });

  it("fails when a chunk carries react's own bytes — the embedded-copy shape", () => {
    chunk(
      "embedded/react.js",
      'const RE_ELEMENT = Symbol.for("react.element"); exports.createElement = () => RE_ELEMENT;',
    );
    expect(() => assertNoUiSingletonEmbed(join(tmpRoot, "embedded"))).toThrow(/embeds react/);
  });

  it("names react-dom's marker distinctly", () => {
    chunk(
      "embedded-dom/react-dom.js",
      'const RE_PORTAL = Symbol.for("react.portal"); exports.createPortal = () => RE_PORTAL;',
    );
    try {
      assertNoUiSingletonEmbed(join(tmpRoot, "embedded-dom"));
      expect.unreachable("probe must throw");
    } catch (error) {
      expect((error as Error).message).toContain("embeds react-dom");
    }
  });
});

describe("assertExternalizedNamesResolve", () => {
  it("passes when every externalized everything-dev name resolves from the cwd", () => {
    chunk("resolve-ok/index.js", 'require("everything-dev/db"); require("node:fs");');
    expect(() =>
      assertExternalizedNamesResolve({
        distRoot: join(tmpRoot, "resolve-ok"),
        cwd: join(import.meta.dirname, "..", ".."),
        prefixes: ["everything-dev/"],
      }),
    ).not.toThrow();
  });

  it("fails with the specifier and its referencing files when a name does not resolve", () => {
    chunk(
      "resolve-bad/server.js",
      'require("everything-dev/no-such-subpath");\nrequire("everything-dev/db");',
    );
    try {
      assertExternalizedNamesResolve({
        distRoot: join(tmpRoot, "resolve-bad"),
        cwd: join(import.meta.dirname, "..", ".."),
        prefixes: ["everything-dev/"],
      });
      expect.unreachable("probe must throw");
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain("everything-dev/no-such-subpath");
      expect(message).toContain("server.js");
      expect(message).not.toContain("everything-dev/db");
    }
  });

  it("ignores non-matching bare specifiers", () => {
    chunk("resolve-none/index.js", 'const a = require("react"); const b = require("zod");');
    expect(() =>
      assertExternalizedNamesResolve({
        distRoot: join(tmpRoot, "resolve-none"),
        cwd: join(import.meta.dirname, "..", ".."),
        prefixes: ["everything-dev/"],
      }),
    ).not.toThrow();
  });
});
