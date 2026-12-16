#!/usr/bin/env node
import { readFileSync } from "node:fs";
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

const configUrl =
  `${registry}/latest/${account}/${account}/` +
  encodeURIComponent(`apps/${account}/${gateway}/bos.config.json`);

const fetchJson = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} — HTTP ${res.status}`);
  return res.json();
};

const publishedConfigValue = async () => {
  const payload = await fetchJson(configUrl);
  const raw = payload?.entries?.[0]?.value ?? payload?.value;
  return typeof raw === "string" ? JSON.parse(raw) : raw;
};

const slotPin = (entry) =>
  entry && typeof entry === "object" && entry.production && entry.digest?.manifest
    ? { base: entry.production.replace(/\/$/, ""), manifest: entry.digest.manifest }
    : null;

const chainEveryPluginVersion = async () => {
  const config = await publishedConfigValue();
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

export const BACKCOMPAT_PIN_PATH = join("tests", "regression", "backcompat-pin.json");

/** A definitively stale pin — the fixture tests a dead composition. */
export class StalePinError extends Error {}

/**
 * The committed pin (issue #1668): the release record the backcompat plane
 * must test. Bumping it is the deliberate act that advances the compat
 * window; the gate below refuses to let a stale pin degrade into oblique
 * SSR-shape failures downstream.
 */
export function readBackcompatPin(pinPath = join(repoRoot, BACKCOMPAT_PIN_PATH)) {
  let raw;
  try {
    raw = readFileSync(pinPath, "utf-8");
  } catch (error) {
    throw new StalePinError(
      `backcompat pin file missing (${pinPath}): ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let pin;
  try {
    pin = JSON.parse(raw);
  } catch (error) {
    throw new StalePinError(
      `backcompat pin file unreadable (${pinPath}): ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof pin?.release !== "string" || !pin.release.trim()) {
    throw new StalePinError(
      `backcompat pin file invalid (${pinPath}) — expected { "release": "<framework version>" }`,
    );
  }
  return pin.release.trim();
}

/**
 * The stale-pin gate: the pin must name the workspace's own framework
 * version (the release the train just cut) and the record must serve with
 * its remote map. Definitive drift throws `StalePinError`; a registry
 * outage returns `undetermined` so it cannot mask a real regression.
 */
export async function pinGate(
  frameworkVersion = require("everything-dev/package.json").version,
  pinPath = join(repoRoot, BACKCOMPAT_PIN_PATH),
) {
  const release = readBackcompatPin(pinPath);
  if (release !== frameworkVersion) {
    throw new StalePinError(
      `pinned release ${release} but the workspace framework is ${frameworkVersion} — ` +
        `bump ${BACKCOMPAT_PIN_PATH} to ${frameworkVersion}; the release train cut a ` +
        "composition newer than the one the plane pins",
    );
  }
  const recordUrl =
    `${registry}/latest/${account}/${account}/` +
    encodeURIComponent(`apps/${account}/${gateway}/versions/${release}.json`);
  let payload;
  try {
    payload = await fetchJson(recordUrl);
  } catch (error) {
    return {
      release,
      frameworkVersion,
      undetermined: true,
      reason: `${recordUrl}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const raw = payload?.entries?.[0]?.value ?? payload?.value;
  const record = typeof raw === "string" ? JSON.parse(raw) : raw;
  const remoteCount = record?.remotes ? Object.keys(record.remotes).length : 0;
  if (remoteCount === 0) {
    throw new StalePinError(
      `pinned release ${release} serves no remote map — bump ${BACKCOMPAT_PIN_PATH} ` +
        "to a release composed with immutable remotes",
    );
  }
  return { release, frameworkVersion, remoteCount };
}

const thisFile = fileURLToPath(import.meta.url);
const isDirectRun = Boolean(process.argv[1]) && resolve(process.argv[1]) === thisFile;

if (isDirectRun) {
  const json = process.argv.includes("--json");
  try {
    const pin = await pinGate();
    if (pin.undetermined) {
      console.log(
        `backcompat pin: undetermined (${pin.reason}) — running the leg anyway; ` +
          "a registry/CDN outage must not mask a real regression",
      );
    } else if (json) {
      console.log(JSON.stringify({ pin, workspace: workspaceVersion }, null, 2));
    } else {
      console.log(
        `backcompat pin: ${pin.release} serves ${pin.remoteCount} remotes ` +
          `(framework ${pin.frameworkVersion})`,
      );
    }
  } catch (error) {
    if (error instanceof StalePinError) {
      const message = error.message;
      if (json) console.log(JSON.stringify({ error: message }));
      console.log(`backcompat pin: stale — ${message}`);
      console.log(
        "The nightly fails loud on a stale pin (issue #1668) — bump the pin; " +
          "do not debug SSR-shape failures while the fixture tests a dead composition.",
      );
      process.exit(3);
    }
    console.log(
      `backcompat pin: undetermined (${error?.message ?? error}) — running the leg anyway; ` +
        "a registry/CDN outage must not mask a real regression",
    );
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
        "a registry/CDN outage must not mask a real regression",
    );
    process.exit(0);
  }
}
