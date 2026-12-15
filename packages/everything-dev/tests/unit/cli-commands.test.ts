import { describe, expect, it } from "vitest";
import { bosCommands, frontDoorOrder } from "../../src/cli/commands";
import { compileCommandParams, kebabFlagName } from "../../src/cli/flags";
import { probeCommandInput, runCliRoot } from "../helpers/cli-probe";

describe("the compiled command surface", () => {
  it("covers the meta keys with commands; the five loop commands come first", () => {
    const commands = bosCommands();
    expect(commands.length).toBeGreaterThanOrEqual(30);
    expect(frontDoorOrder).toEqual(["init", "pluginAdd", "dev", "check", "deploy"]);
  });

  it("compiles kebab-case flag names from the schema fields", () => {
    expect(kebabFlagName("configPath")).toBe("config-path");
    expect(kebabFlagName("remotePlugins")).toBe("remote-plugins");
    const { params, positionals } = compileCommandParams("pluginAdd");
    expect(Object.keys(params)).toContain("key");
    expect(Object.keys(params)).toContain("source");
    expect(positionals).toEqual(["key"]);
  });

  it("dev compiles booleans, literals, numbers, and repeatable string arrays", () => {
    const { params } = compileCommandParams("dev");
    expect(Object.keys(params)).toEqual(
      expect.arrayContaining(["host", "remotePlugins", "proxy", "port", "verbose", "logLevel"]),
    );
  });
});

describe("flag parsing through the real compiled specs", () => {
  it("dev --no-ssr parses to an explicit false — distinguishable from an absent flag", async () => {
    const probe = await probeCommandInput("dev", ["dev", "--no-ssr"]);
    expect(probe.outcome).toBe("success");
    expect(probe.captured).toMatchObject({ ssr: false });
  });

  it("dev --ssr parses to true — a compat no-op the intent computation ignores", async () => {
    const probe = await probeCommandInput("dev", ["dev", "--ssr"]);
    expect(probe.captured).toMatchObject({ ssr: true });
  });

  it("no flag leaves ssr absent — the default intent applies", async () => {
    const probe = await probeCommandInput("dev", ["dev", "--port", "3100"]);
    expect(probe.captured).toMatchObject({ port: 3100 });
    expect(probe.captured).not.toHaveProperty("ssr");
  });

  it("repeated flags collect the values; absent arrays stay absent", async () => {
    const probe = await probeCommandInput("dev", [
      "dev",
      "--remote-plugins",
      "auth",
      "--remote-plugins",
      "registry",
    ]);
    expect(probe.captured).toMatchObject({ remotePlugins: ["auth", "registry"] });

    const bare = await probeCommandInput("dev", ["dev"]);
    expect(bare.captured).not.toHaveProperty("remotePlugins");
  });

  it("defaults ride along when the flag is absent (dev defaults local sources)", async () => {
    const probe = await probeCommandInput("dev", ["dev"]);
    expect(probe.captured).toMatchObject({ host: "local", ui: "local", api: "local" });
  });

  it("positional fields land as arguments (plugin add <key>)", async () => {
    const probe = await probeCommandInput("pluginAdd", [
      "add",
      "auth",
      "--source",
      "local:plugins/auth",
    ]);
    expect(probe.captured).toMatchObject({ key: "auth", source: "local:plugins/auth" });
  });

  it("positional fields keep their flag twin — init --domain parses like the bare argument", async () => {
    const asFlag = await probeCommandInput("init", [
      "init",
      "--no-install",
      "--domain",
      "test.dev",
    ]);
    expect(asFlag.outcome).toBe("success");
    expect(asFlag.captured).toMatchObject({ domain: "test.dev", noInstall: true });
    expect(asFlag.captured).not.toHaveProperty("domainFlag");

    const asPositional = await probeCommandInput("init", ["init", "--no-install", "test.dev"]);
    expect(asPositional.captured).toMatchObject({ domain: "test.dev" });

    const both = await probeCommandInput("init", [
      "init",
      "--no-install",
      "--domain",
      "flag.dev",
      "positional.dev",
    ]);
    expect(both.captured).toMatchObject({ domain: "positional.dev" });
  });

  it("the #505 regression: upgrade's boolean trio parses; a version string on --from is refused", async () => {
    const probe = await probeCommandInput("upgrade", [
      "upgrade",
      "--migrations-only",
      "--no-install",
      "--json",
    ]);
    expect(probe.outcome).toBe("success");
    expect(probe.captured).toMatchObject({ migrationsOnly: true, noInstall: true, json: true });

    const refused = await probeCommandInput("upgrade", ["upgrade", "--from", "^2.0.0"]);
    expect(refused.outcome).toBe("failure");
  });

  it("unknown flags fail the parse", async () => {
    const probe = await probeCommandInput("dev", ["dev", "--wat"]);
    expect(probe.outcome).toBe("failure");
  });
});

describe("the root surface", () => {
  it("--help exits successfully and lists the loop framing", async () => {
    const probe = await runCliRoot(["--help"]);
    expect(probe.outcome).toBe("success");
    expect(probe.output).toContain("init");
    expect(probe.output).toContain("plugin");
    expect(probe.output).toContain("dev");
    expect(probe.output).toContain("deploy");
  });

  it("an unknown command prints usage and fails (exit 1 for scripts)", async () => {
    const probe = await runCliRoot(["nope"]);
    expect(probe.outcome).toBe("failure");
    expect(probe.output).toContain("USAGE");
  });

  it("--version exits successfully", async () => {
    const probe = await runCliRoot(["--version"]);
    expect(probe.outcome).toBe("success");
  });
});
