import { describe, expect, it } from "vitest";
import { bosCommands } from "../../src/cli/commands";
import { kebabFlagName } from "../../src/cli/flags";
import { probeCommandInput, runCliRoot } from "../helpers/cli-probe";

describe("the compiled command surface", () => {
  it("every meta key compiles into the command tree", () => {
    expect(bosCommands().length).toBeGreaterThanOrEqual(30);
  });

  it("compiles kebab-case flag names from the schema fields", () => {
    expect(kebabFlagName("configPath")).toBe("config-path");
    expect(kebabFlagName("remotePlugins")).toBe("remote-plugins");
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

  it("dev --plan parses as a boolean and stays absent without the flag (#1587)", async () => {
    const probe = await probeCommandInput("dev", ["dev", "--plan"]);
    expect(probe.outcome).toBe("success");
    expect(probe.captured).toMatchObject({ plan: true });

    const bare = await probeCommandInput("dev", ["dev"]);
    expect(bare.captured).not.toHaveProperty("plan");
  });

  it("--no-attach repeats per unit and stays absent without the flag (#1585)", async () => {
    const probe = await probeCommandInput("dev", [
      "dev",
      "--no-attach",
      "host",
      "--no-attach",
      "plugin:votes",
    ]);
    expect(probe.outcome).toBe("success");
    expect(probe.captured).toMatchObject({ noAttach: ["host", "plugin:votes"] });

    const bare = await probeCommandInput("dev", ["dev"]);
    expect(bare.captured).not.toHaveProperty("noAttach");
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

  it("init --yes parses and answers to its -y alias; absent defaults false", async () => {
    const short = await probeCommandInput("init", ["init", "--no-install", "test.dev", "-y"]);
    expect(short.outcome).toBe("success");
    expect(short.captured).toMatchObject({ domain: "test.dev", yes: true, noInstall: true });

    const long = await probeCommandInput("init", ["init", "--no-install", "test.dev", "--yes"]);
    expect(long.outcome).toBe("success");
    expect(long.captured).toMatchObject({ yes: true });

    const absent = await probeCommandInput("init", ["init", "--no-install", "test.dev"]);
    expect(absent.outcome).toBe("success");
    expect(absent.captured).toMatchObject({ yes: false });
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

  it("repeatable literal flags accumulate — --overrides in both rc.50 syntaxes (#1715)", async () => {
    const repeated = await probeCommandInput("init", [
      "init",
      "--overrides",
      "ui",
      "--overrides",
      "api",
    ]);
    expect(repeated.outcome).toBe("success");
    expect(repeated.captured).toMatchObject({ overrides: ["ui", "api"] });

    const single = await probeCommandInput("init", ["init", "--overrides", "ui"]);
    expect(single.outcome).toBe("success");
    expect(single.captured).toMatchObject({ overrides: ["ui"] });

    const absent = await probeCommandInput("init", ["init", "--domain", "test.dev"]);
    expect(absent.captured).not.toHaveProperty("overrides");
  });

  it("a single-literal flag stays a scalar — repetition doesn't leak across shapes (#1715)", async () => {
    const probe = await probeCommandInput("init", ["init", "--level", "advanced"]);
    expect(probe.outcome).toBe("success");
    expect(probe.captured).toMatchObject({ level: "advanced" });

    const bad = await probeCommandInput("init", ["init", "--overrides", "nope"]);
    expect(bad.outcome).toBe("failure");
    expect(bad.output).toContain("overrides");
  });

  it("comma-joined repeats are refused with a named-flag diagnostic (#1715)", async () => {
    const probe = await probeCommandInput("init", ["init", "--overrides", "ui,api"]);
    expect(probe.outcome).toBe("failure");
    const parseErrors = (probe.error as { errors?: Array<{ message?: string }> }).errors ?? [];
    const messages = parseErrors.map((entry) => entry.message ?? "").join("\n");
    expect(messages).toContain('Invalid value for flag --overrides: "ui,api"');
    expect(messages).toContain('"ui" | "api" | "host" | "plugins"');
  });

  it("an unknown flag renders a one-line error naming the flag, not bare help (#1715)", async () => {
    const probe = await probeCommandInput("init", ["init", "--wat"]);
    expect(probe.outcome).toBe("failure");
    const { renderCliParseErrors } = await import("../../src/cli/main");
    const parseErrors = (probe.error as { errors?: ReadonlyArray<unknown> }).errors ?? [];
    const lines = renderCliParseErrors(parseErrors).join("\n");
    expect(lines).toContain("wat");
    expect(lines).toContain("--help");
    expect(lines).not.toContain("USAGE");
  });

  it("the retired --deploy flag renders the migration pointer, not a bare unknown-flag error (#1735)", async () => {
    const probe = await probeCommandInput("publish", ["publish", "--deploy"]);
    expect(probe.outcome).toBe("failure");
    const { renderCliParseErrors } = await import("../../src/cli/main");
    const parseErrors = (probe.error as { errors?: ReadonlyArray<unknown> }).errors ?? [];
    const lines = renderCliParseErrors(parseErrors).join("\n");
    expect(lines).toContain("`--deploy` is retired");
    expect(lines).toContain("`bos publish` is config-only; `bos deploy` runs the full train");
    expect(lines).toContain("ci.railway.service");
    expect(lines).not.toContain("USAGE");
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
