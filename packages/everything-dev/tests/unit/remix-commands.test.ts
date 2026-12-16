import { describe, expect, it } from "vitest";
import {
  buildRemixAppDescriptor,
  buildRemixImportCommand,
  buildRemixInitCommand,
} from "../../src/ui/remix";
import { probeCommandInput } from "../helpers/cli-probe";

const argv = (command: string): string[] => command.split(" ").slice(1);

describe("buildRemixInitCommand — parsed by the real init parser", () => {
  it("the Use command (extends only) parses cleanly", async () => {
    const command = buildRemixInitCommand({ extendsRef: "dev.everything.near/everything.dev" });
    expect(command).toBe("bos init --extends dev.everything.near/everything.dev --no-interactive");
    const result = await probeCommandInput("init", argv(command));
    expect(result.outcome).toBe("success");
    expect(result.captured).toMatchObject({
      extends: "dev.everything.near/everything.dev",
      noInteractive: true,
    });
  });

  it("the Extend command parses the domain positional, level, account, plugins, and overrides", async () => {
    const command = buildRemixInitCommand({
      extendsRef: "bos://dev.everything.near/everything.dev",
      domain: "myapp.everything.dev",
      account: "myapp.near",
      level: "advanced",
      plugins: ["ai", "docs"],
      overrides: ["plugins"],
    });
    expect(command).toBe(
      "bos init myapp.everything.dev --extends bos://dev.everything.near/everything.dev --account myapp.near --level advanced --plugins ai --plugins docs --overrides plugins --no-interactive",
    );
    const result = await probeCommandInput("init", argv(command));
    expect(result.outcome).toBe("success");
    expect(result.captured).toMatchObject({
      extends: "bos://dev.everything.near/everything.dev",
      domain: "myapp.everything.dev",
      account: "myapp.near",
      level: "advanced",
      plugins: ["ai", "docs"],
      overrides: "plugins",
    });
  });

  it("a composed init command with --no-install parses", async () => {
    const command = buildRemixInitCommand({
      extendsRef: "parent.near/app",
      level: "simple",
      compose: ["votes"],
      noInstall: true,
    });
    const result = await probeCommandInput("init", argv(command));
    expect(result.outcome).toBe("success");
    expect(result.captured).toMatchObject({ compose: ["votes"], noInstall: true });
  });
});

describe("buildRemixImportCommand — parsed by the real import parser", () => {
  it("the dry-run preview parses with dryRun captured", async () => {
    const command = buildRemixImportCommand({
      workspace: "ui",
      from: "owner/repo@main",
      dryRun: true,
    });
    expect(command).toBe("bos import ui --from owner/repo@main --dry-run");
    const result = await probeCommandInput("import", argv(command));
    expect(result.outcome).toBe("success");
    expect(result.captured).toMatchObject({
      workspace: "ui",
      from: "owner/repo@main",
      dryRun: true,
    });
  });

  it("the pinned import with --yes parses the positional workspace", async () => {
    const command = buildRemixImportCommand({
      workspace: "plugins/auth",
      from: "bos://dev.everything.near/auth",
      yes: true,
    });
    const result = await probeCommandInput("import", argv(command));
    expect(result.outcome).toBe("success");
    expect(result.captured).toMatchObject({
      workspace: "plugins/auth",
      from: "bos://dev.everything.near/auth",
      yes: true,
      dryRun: false,
    });
  });
});

describe("buildRemixAppDescriptor", () => {
  it("emits the App() literal in the scaffolded shape", () => {
    const source = buildRemixAppDescriptor({
      extendsRef: "bos://dev.everything.near/everything.dev",
      account: "myapp.near",
      domain: "myapp.everything.dev",
      title: "My App",
      level: "simple",
      plugins: [{ key: "ai", sourceRef: "bos://dev.everything.near/ai" }],
    });
    expect(source).toContain('import { App } from "everything-dev/descriptor";');
    expect(source).toContain("export default App({");
    expect(source).toContain('extends: "bos://dev.everything.near/everything.dev",');
    expect(source).toContain('account: "myapp.near",');
    expect(source).toContain('domain: "myapp.everything.dev",');
    expect(source).toContain('starter: "simple",');
    expect(source).toContain('ai: { extends: "bos://dev.everything.near/ai" },');
  });

  it("omits absent optionals — no empty blocks", () => {
    const source = buildRemixAppDescriptor({
      extendsRef: "parent.near/app",
      account: "a.near",
      domain: "a.example.dev",
    });
    expect(source).not.toContain("starter:");
    expect(source).not.toContain("title:");
    expect(source).not.toContain("plugins:");
  });
});
