#!/usr/bin/env node
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");

const require = createRequire(join(repoRoot, "package.json"));
const workspaceVersion = require("every-plugin/package.json").version;

const registry = process.env.BOS_REGISTRY ?? "https://kv.main.fastnear.com/v0";
const account = process.env.BOS_ACCOUNT ?? "dev.everything.near";
const gateway = process.env.BOS_GATEWAY ?? "everything.dev";

const registryKeyUrl = (relKey) =>
  `${registry}/latest/${account}/${account}/` +
  encodeURIComponent(`apps/${account}/${gateway}/${relKey}`);

const fetchJson = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} — HTTP ${res.status}`);
  return res.json();
};

const registryValue = async (relKey) => {
  const payload = await fetchJson(registryKeyUrl(relKey));
  const raw = payload?.entries?.[0]?.value ?? payload?.value;
  return typeof raw === "string" ? JSON.parse(raw) : raw;
};

const slotPin = (entry) =>
  entry && typeof entry === "object" && entry.production && entry.digest?.manifest
    ? { base: entry.production.replace(/\/$/, ""), manifest: entry.digest.manifest }
    : null;

const chainEveryPluginVersion = async () => {
  const config = await registryValue("bos.config.json");
  const slots = ["app.api", "plugins.template", "plugins.registry"];
  for (const slot of slots) {
    const [section, key] = slot.split(".");
    const entry = section === "app" ? config.app?.[key] : config.plugins?.[key];
    const pin = slotPin(entry);
    if (!pin) continue;
    const manifest = await fetchJson(`${pin.base}/${pin.manifest}`);
    const shared = manifest?.shared;
    if (shared && typeof shared["every-plugin"] === "string") {
      return shared["every-plugin"];
    }
  }
  throw new Error("no published slot declares a shared every-plugin version");
};

/** A definitively broken release target — the plane must not boot against it. */
export class StalePinError extends Error {}

/**
 * The pin gate (issue #1668): the plane tests the last released composition,
 * derived from the registry's release tag — nothing is hand-bumped. The gate
 * verifies the tagged record actually serves with its remote map before the
 * 8-minute boot: a broken release target fails loud (exit 3), while a target
 * that cannot be established (no tag, registry outage) skips the leg — a
 * pinned leg must never fall back to testing `latest`.
 */
export async function pinGate() {
  let tag;
  try {
    tag = await registryValue("manifest.json");
  } catch (error) {
    return {
      undetermined: true,
      reason: `release tag unreachable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const release = tag?.version;
  if (typeof release !== "string" || !release) {
    return {
      undetermined: true,
      reason: "no release tag at manifest.json — there is no released composition to pin yet",
    };
  }
  let record;
  try {
    record = await registryValue(`versions/${release}.json`);
  } catch (error) {
    return {
      undetermined: true,
      reason: `release record unreachable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const remoteCount = record?.remotes ? Object.keys(record.remotes).length : 0;
  if (!record || remoteCount === 0) {
    throw new StalePinError(
      `release ${release} serves no remote map at versions/${release}.json — ` +
        "the train stranded its record; cut or repair the release before running the plane",
    );
  }
  return { release, remoteCount };
}

const thisFile = fileURLToPath(import.meta.url);
const isDirectRun = Boolean(process.argv[1]) && resolve(process.argv[1]) === thisFile;

if (isDirectRun) {
  const json = process.argv.includes("--json");
  let pin;
  try {
    pin = await pinGate();
  } catch (error) {
    const message =
      error instanceof StalePinError ? error.message : String(error?.message ?? error);
    if (json) console.log(JSON.stringify({ error: message }));
    console.log(`backcompat pin: stale — ${message}`);
    console.log(
      "The nightly fails loud on a broken release target (issue #1668) — " +
        "do not debug SSR-shape failures while the fixture has no frozen composition to test.",
    );
    process.exit(3);
  }
  if (pin.undetermined) {
    if (json) console.log(JSON.stringify({ pin }, null, 2));
    console.log(
      `backcompat pin: undetermined (${pin.reason}) — skipping the leg; ` +
        "a pinned leg cannot fall back to testing latest",
    );
    process.exit(2);
  }
  if (json) {
    console.log(JSON.stringify({ pin, workspace: workspaceVersion }, null, 2));
  } else {
    console.log(`backcompat pin: release ${pin.release} serves ${pin.remoteCount} remotes`);
  }
  try {
    const chainVersion = await chainEveryPluginVersion();
    if (json) {
      console.log(JSON.stringify({ workspace: workspaceVersion, chain: chainVersion }, null, 2));
    }
    if (chainVersion === workspaceVersion) {
      if (!json) console.log(`backcompat window: aligned (every-plugin ${workspaceVersion})`);
      process.exit(0);
    }
    if (!json) {
      console.log(
        `backcompat window: skewed — workspace every-plugin ${workspaceVersion} ` +
          `vs published chain ${chainVersion}. The MF share scope refuses ` +
          `cross-version consumption (plan 068 row 18); the published-chain ` +
          `contract runs when the train closes the window.`,
      );
    }
    process.exit(2);
  } catch (error) {
    if (json) console.log(JSON.stringify({ error: String(error?.message ?? error) }));
    console.log(
      `backcompat window: undetermined (${error?.message ?? error}) — running the leg anyway; ` +
        "the pin is established, so a window-check outage must not mask a real regression",
    );
    process.exit(0);
  }
}
