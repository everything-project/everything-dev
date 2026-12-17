import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stripBrandAssets, stripBrandHeadRefs } from "../../src/services/scaffold/init";

const dirs: string[] = [];

function scratch(): string {
  const dir = join(tmpdir(), `init-brand-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const HEAD = `import { getSocialImageMeta } from "everything-dev/ui/metadata";
import { Link } from "@tanstack/react-router";

export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({
    meta: [
      { name: "robots", content: "index, follow" },
      ...getSocialImageMeta({
        imageUrl: siteUrl ? \`\${siteUrl}/metadata.png\` : "/metadata.png",
        title,
        description,
        siteName: title,
        siteUrl,
        alt: description,
      }),
    ],
    links: [
      { rel: "stylesheet", href: "/static/css/style.css" },
      { rel: "shortcut icon", href: "/favicon.ico" },
      { rel: "icon", href: "/favicon.ico" },
      { rel: "icon", type: "image/png", sizes: "96x96", href: "/favicon-96x96.png" },
      {
        rel: "apple-touch-icon",
        sizes: "180x180",
        href: "/apple-touch-icon.png",
      },
      { rel: "manifest", href: "/site.webmanifest" },
      ...(siteUrl ? [{ rel: "canonical", href: siteUrl }] : []),
    ],
  }),
});
`;

describe("stripBrandHeadRefs (#1722)", () => {
  it("removes the brand head entries, the social spread, and its import", () => {
    const next = stripBrandHeadRefs(HEAD);
    expect(next).not.toContain("favicon");
    expect(next).not.toContain("apple-touch-icon");
    expect(next).not.toContain("site.webmanifest");
    expect(next).not.toContain("getSocialImageMeta");
    expect(next).not.toContain("metadata.png");
  });

  it("keeps the non-brand head entries", () => {
    const next = stripBrandHeadRefs(HEAD);
    expect(next).toContain('rel: "stylesheet"');
    expect(next).toContain('rel: "canonical"');
    expect(next).toContain('{ name: "robots", content: "index, follow" }');
    expect(next).toContain('import { Link } from "@tanstack/react-router"');
  });

  it("stays syntactically valid — no double separators or stray commas", () => {
    const next = stripBrandHeadRefs(HEAD);
    expect(next).not.toContain(",\n,");
    expect(next).not.toContain("[,\n");
    expect(next).not.toMatch(/\n\s*,/);
  });

  it("is idempotent — a second run rewrites nothing", () => {
    const once = stripBrandHeadRefs(HEAD);
    expect(stripBrandHeadRefs(once)).toBe(once);
  });

  it("throws when a marker survives outside an entry (template drift)", () => {
    const drifted = 'const x = "/favicon.ico";\n';
    expect(() => stripBrandHeadRefs(drifted)).toThrow("no opening brace above the head entry");
    const stranded = 'const meta = { alt: "/site.webmanifest" };\n';
    expect(() => stripBrandHeadRefs(stranded)).toThrow("no opening brace above the head entry");
  });

  it("is a no-op on an already-clean head", () => {
    const clean = 'const links = [{ rel: "stylesheet", href: "/style.css" }];\n';
    expect(stripBrandHeadRefs(clean)).toBe(clean);
  });
});

describe("stripBrandAssets (#1722)", () => {
  it("strips the head references and deletes the copied brand files", () => {
    const dir = scratch();
    const publicDir = join(dir, "ui", "public");
    mkdirSync(join(dir, "ui", "src", "routes"), { recursive: true });
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(join(dir, "ui", "src", "routes", "__root.tsx"), HEAD);
    writeFileSync(join(publicDir, "favicon.ico"), "x");
    writeFileSync(join(publicDir, "metadata.png"), "x");
    writeFileSync(join(publicDir, "site.webmanifest"), "x");
    writeFileSync(join(publicDir, "robots.txt"), "x");

    stripBrandAssets(dir);

    expect(existsSync(join(publicDir, "favicon.ico"))).toBe(false);
    expect(existsSync(join(publicDir, "metadata.png"))).toBe(false);
    expect(existsSync(join(publicDir, "site.webmanifest"))).toBe(false);
    expect(existsSync(join(publicDir, "robots.txt"))).toBe(true);
    const root = readRoot(dir);
    expect(root).not.toContain("favicon");
    expect(root).toContain("robots");
  });

  it("is idempotent on a tree with no brand assets", () => {
    const dir = scratch();
    mkdirSync(join(dir, "ui", "src", "routes"), { recursive: true });
    writeFileSync(join(dir, "ui", "src", "routes", "__root.tsx"), "export {};\n");
    stripBrandAssets(dir);
    expect(readRoot(dir)).toBe("export {};\n");
  });
});

function readRoot(dir: string): string {
  return readFileSync(join(dir, "ui", "src", "routes", "__root.tsx"), "utf-8");
}
