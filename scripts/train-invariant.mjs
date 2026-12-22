#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FASTKV_MAINNET_URL = "https://kv.main.fastnear.com";
const REGISTRY_NAMESPACE_MAINNET = "dev.everything.near";
const NPM_REGISTRY = "https://registry.npmjs.org";
const MANIFEST_ACCEPT =
  "application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json";
const GITHUB_API = "https://api.github.com";
const STARTER_LOCK_KEYS = [
  "simple-ui",
  "simple-ui+api",
  "simple-full",
  "advanced-ui",
  "advanced-ui+api",
  "advanced-full",
];

const args = process.argv.slice(2);
function flag(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

export function fastkvLatestUrl(account, gateway, keyPath) {
  const key = `apps/${account}/${gateway}/${keyPath}`;
  return fastkvUrlForKey(account, key);
}

export function fastkvUrlForKey(account, key) {
  return `${FASTKV_MAINNET_URL}/v0/latest/${encodeURIComponent(REGISTRY_NAMESPACE_MAINNET)}/${encodeURIComponent(account)}/${encodeURIComponent(key)}`;
}

async function readFastkvUrl(fetchImpl, url, label) {
  const response = await fetchImpl(url, {
    headers: { accept: "application/json", "content-type": "application/json" },
  });
  if (!response.ok) {
    throw new Error(`FastKV read ${label} → HTTP ${response.status}`);
  }
  const payload = await response.json();
  const value = payload?.entries?.find(Boolean)?.value;
  if (value === undefined || value === null || value === "") {
    throw new Error(`FastKV key ${label} is absent — the pointer publish did not land`);
  }
  return typeof value === "string" ? JSON.parse(value) : value;
}

async function readFastkvKey(fetchImpl, account, gateway, keyPath) {
  return readFastkvUrl(fetchImpl, fastkvLatestUrl(account, gateway, keyPath), keyPath);
}

export function distTagFor(version) {
  return /-/.test(version) ? "rc" : "latest";
}

export async function releaseRecordLeg(fetchImpl, repository, version, token) {
  if (!token) {
    return {
      ok: false,
      detail:
        "GH_TOKEN unavailable — the release record cannot be verified (fail loud, never green over an unverified record)",
    };
  }
  let response;
  try {
    response = await fetchImpl(`${GITHUB_API}/repos/${repository}/releases/tags/v${version}`, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
      },
    });
  } catch (error) {
    return { ok: false, detail: `release record read failed: ${error}` };
  }
  if (response.status === 404) {
    return { ok: false, detail: `canonical release v${version} does not exist` };
  }
  if (!response.ok) {
    return { ok: false, detail: `release record read → HTTP ${response.status}` };
  }
  const body = await response.json();
  const present = new Set((body.assets ?? []).map((asset) => asset.name));
  const missing = STARTER_LOCK_KEYS.map((key) => `${key}.pnpm-lock.yaml`).filter(
    (name) => !present.has(name),
  );
  if (missing.length > 0) {
    return {
      ok: false,
      detail: `release v${version} is missing assets: ${missing.join(", ")}`,
    };
  }
  return {
    ok: true,
    detail: `release v${version} present with all ${STARTER_LOCK_KEYS.length} lock assets`,
  };
}

export async function npmLeg(fetchImpl, npmPackage, version, distTag) {
  const expected = distTag ?? distTagFor(version);
  let doc;
  try {
    const response = await fetchImpl(`${NPM_REGISTRY}/${npmPackage}`, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      return { ok: false, detail: `npm packument ${npmPackage} → HTTP ${response.status}` };
    }
    doc = await response.json();
  } catch (error) {
    return { ok: false, detail: `npm packument ${npmPackage} unreadable: ${String(error)}` };
  }
  const tagged = doc?.["dist-tags"]?.[expected];
  if (tagged === undefined) {
    return { ok: false, detail: `npm dist-tag ${npmPackage}@${expected} does not exist` };
  }
  return {
    ok: tagged === version,
    detail:
      tagged === version
        ? `npm dist-tag ${npmPackage}@${expected} = ${tagged}`
        : `npm dist-tag ${npmPackage}@${expected} = ${tagged}, expected ${version}`,
  };
}

export async function pointerLeg(fetchImpl, account, gateway, version) {
  let tag;
  try {
    tag = await readFastkvKey(fetchImpl, account, gateway, "manifest.json");
  } catch (error) {
    return { ok: false, detail: `pointer manifest.json unreadable: ${String(error)}` };
  }
  return {
    ok: tag?.version === version,
    detail:
      tag?.version === version
        ? `pointer manifest.json version = ${tag.version}`
        : `pointer manifest.json version = ${tag?.version ?? "unreadable"}, expected ${version}`,
    ...(tag?.digest !== undefined ? { digest: tag.digest } : {}),
  };
}

export async function slotLeg(fetchImpl, account, gateway, version, expectedDigest) {
  let record;
  try {
    record = await readFastkvKey(fetchImpl, account, gateway, `versions/${version}.json`);
  } catch (error) {
    return {
      ok: false,
      detail: `version record versions/${version}.json unreadable: ${String(error)}`,
    };
  }
  const bytes = typeof record === "string" ? record : JSON.stringify(record);
  const digest = createHash("sha256").update(bytes).digest("hex");
  return {
    ok: digest === expectedDigest,
    detail:
      digest === expectedDigest
        ? `version record versions/${version}.json digest matches the pointer (${digest.slice(0, 12)}…)`
        : `version record digest ${digest.slice(0, 12)}… != pointer digest ${String(expectedDigest).slice(0, 12)}… — the slot and the pointer disagree`,
  };
}

export function registryManifestUrl(image, tag) {
  const slash = image.indexOf("/");
  if (slash <= 0 || slash === image.length - 1) return null;
  const host = image.slice(0, slash);
  const repository = image.slice(slash + 1);
  return `https://${host}/v2/${repository}/manifests/${tag}`;
}

export async function imageLeg(fetchImpl, image, tag, expectedDigest) {
  const manifestUrl = registryManifestUrl(image, tag);
  if (!manifestUrl) {
    return { ok: false, detail: `unparsable image ref ${image}` };
  }
  const head = async (headers) => {
    try {
      return await fetchImpl(manifestUrl, {
        method: "HEAD",
        headers: { Accept: MANIFEST_ACCEPT, ...headers },
      });
    } catch (error) {
      throw new Error(`registry ${image} unreachable while resolving ${tag}: ${String(error)}`);
    }
  };
  let response = await head({});
  if (response.status === 401) {
    const challenge = response.headers?.get?.("www-authenticate") ?? "";
    const realm = /realm="([^"]+)"/.exec(challenge)?.[1];
    if (realm) {
      const tokenUrl = new URL(realm);
      const service = /service="([^"]+)"/.exec(challenge)?.[1];
      const scope = /scope="([^"]+)"/.exec(challenge)?.[1];
      if (service) tokenUrl.searchParams.set("service", service);
      if (scope) tokenUrl.searchParams.set("scope", scope);
      const tokenRes = await fetchImpl(tokenUrl.href, { headers: { Accept: "application/json" } });
      if (!tokenRes.ok) {
        return {
          ok: false,
          detail: `registry token realm → HTTP ${tokenRes.status} for ${image}:${tag}`,
        };
      }
      const body = await tokenRes.json();
      if (body?.token) {
        response = await head({ Authorization: `Bearer ${body.token}` });
      }
    }
  }
  const digest = response.headers?.get?.("docker-content-digest") ?? null;
  if (!response.ok || !digest) {
    return {
      ok: false,
      detail: `registry has no manifest for ${image}:${tag} (HTTP ${response.status})`,
    };
  }
  return {
    ok: digest === expectedDigest,
    detail:
      digest === expectedDigest
        ? `image ${image}:${tag} digest matches the pushed digest (${digest.slice(0, 19)}…)`
        : `image ${image}:${tag} digest ${digest} != pushed digest ${expectedDigest}`,
  };
}

export function adoptionVersionUrl(gateway) {
  return `https://${gateway}/.well-known/version`;
}

export const UNHEALTHY_WATCH_OUTCOMES = ["swap-failed", "held", "pointer-unreachable"];

export function evaluateAdoptionVersion(version, expectedDigest) {
  if (!version || typeof version !== "object") {
    return { state: "pending", reason: "version endpoint unreadable" };
  }
  const pointerDigest =
    typeof version.pointerDigest === "string" ? version.pointerDigest : undefined;
  const outcome =
    version.watch && typeof version.watch.lastOutcome === "string"
      ? version.watch.lastOutcome
      : undefined;
  const unhealthy = outcome !== undefined && UNHEALTHY_WATCH_OUTCOMES.includes(outcome);
  if (pointerDigest !== expectedDigest) {
    return {
      state: "pending",
      reason:
        `serves ${pointerDigest ?? "no pointer"}, expected ${expectedDigest}` +
        `${unhealthy ? `, watch.lastOutcome: ${outcome}` : ""}`,
    };
  }
  if (unhealthy) {
    return {
      state: "unhealthy",
      reason: `watch.lastOutcome is ${outcome} — the host is not converging on the published pointer`,
    };
  }
  return {
    state: "adopted",
    reason:
      outcome === undefined
        ? "pointer digest matches; the endpoint serves no watch outcome (host watch off)"
        : `pointer digest matches and watch.lastOutcome is ${outcome}`,
  };
}

export async function adoptionLeg(
  fetchImpl,
  gateway,
  expectedDigest,
  {
    budgetMs = 10 * 60_000,
    intervalMs = 15_000,
    now = Date.now,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  } = {},
) {
  const url = adoptionVersionUrl(gateway);
  const deadline = now() + budgetMs;
  let samples = 0;
  let reached = false;
  let lastReason = "the adoption window expired before any sample was taken";
  let lastOutcome;
  while (now() < deadline) {
    let version;
    try {
      const response = await fetchImpl(url, { headers: { accept: "application/json" } });
      version = response.ok ? await response.json() : undefined;
    } catch {
      version = undefined;
    }
    samples += 1;
    if (version) reached = true;
    const verdict = evaluateAdoptionVersion(version, expectedDigest);
    if (verdict.state === "adopted") {
      return { ok: true, detail: `${verdict.reason} (${samples} samples)`, samples };
    }
    lastReason = verdict.reason;
    if (verdict.state === "unhealthy") lastOutcome = verdict.reason;
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await sleep(Math.min(intervalMs, remaining));
  }
  return {
    ok: false,
    detail: reached
      ? `${lastOutcome ?? lastReason} (${samples} samples over ${Math.round(budgetMs / 60_000)}m)`
      : `no serving runtime answered ${url} (${samples} samples)`,
    samples,
  };
}

export async function adoptionExpectedDigest(fetchImpl, account, gateway) {
  const index = await readFastkvUrl(
    fetchImpl,
    fastkvUrlForKey(account, `index/${account}/${gateway}.json`),
    `discovery index ${gateway}`,
  );
  const digest = index?.configDigest;
  if (typeof digest !== "string" || digest === "") {
    throw new Error(`the discovery index for ${gateway} carries no configDigest`);
  }
  return digest;
}

export async function readPointerDigest(fetchImpl, account, gateway) {
  const url = fastkvUrlForKey(account, `index/${account}/${gateway}.json`);
  const response = await fetchImpl(url, {
    headers: { accept: "application/json", "content-type": "application/json" },
  });
  if (!response.ok) {
    if (response.status === 404) return "none";
    throw new Error(`discovery index read ${url} → HTTP ${response.status}`);
  }
  const payload = await response.json();
  const value = payload?.entries?.find(Boolean)?.value;
  const index = typeof value === "string" ? JSON.parse(value) : value;
  const digest = index?.configDigest;
  return typeof digest === "string" && digest !== "" ? digest : "none";
}

async function pointerAuditMain({ account, gateway, expect }) {
  const current = await readPointerDigest(fetch, account, gateway);
  if (expect === "") {
    console.warn(
      "::warning::pointer audit: no pre-deploy baseline was captured (the deploy job ended " +
        "before its capture step, or the capture read failed) — the live pointer state is " +
        "unproven. Check /.well-known/version against the deploy log.",
    );
    return;
  }
  const name = (digest) => (digest === "none" ? "no pointer" : `${digest.slice(0, 12)}…`);
  if (current === expect) {
    console.log(
      `✓ pointer audit green — the live configDigest is unchanged since the pre-deploy ` +
        `baseline (${name(current)}): the failed train moved nothing live`,
    );
    return;
  }
  console.error(
    `::error::the train ended without completing while the live pointer moved ` +
      `(${name(expect)} → ${name(current)}) — a config the gate never verified is live and ` +
      `the serving host may adopt it. Read the deploy log for where the train died, check ` +
      `/.well-known/version, and recover with bos rollback or a re-dispatch from HEAD after fixing.`,
  );
  process.exit(1);
}

async function adoptionMain({ account, gateway, budgetMs, intervalMs }) {
  const expectedDigest = await adoptionExpectedDigest(fetch, account, gateway);
  console.log(
    `adoption invariant — polling ${adoptionVersionUrl(gateway)} for pointer digest ` +
      `${expectedDigest} with a healthy watch.lastOutcome`,
  );
  const result = await adoptionLeg(fetch, gateway, expectedDigest, { budgetMs, intervalMs });
  console.log(`  ${result.ok ? "✓" : "✗"} adoption: ${result.detail}`);
  if (!result.ok) {
    console.error(
      `::error::the deployed host has not adopted the published pointer — the config stays live ` +
        `while the previous generation serves (a mixed generation). Read watch.lastOutcome on ` +
        `${adoptionVersionUrl(gateway)} and the host log; restart the service or roll back.`,
    );
    process.exit(1);
  }
  console.log("✓ adoption invariant green — the serving host adopted the published pointer");
}

async function main() {
  const dryRun = args.includes("--dry-run");
  const adoptionOnly = args.includes("--adoption-only");
  const pointerDigest = args.includes("--pointer-digest");
  const pointerAudit = args.includes("--pointer-audit");
  const rootDir = join(import.meta.dirname, "..");
  let version = flag("--version");
  if (!version) {
    version = JSON.parse(
      readFileSync(join(rootDir, "packages", "everything-dev", "package.json"), "utf8"),
    ).version;
  }
  const repository = process.env.GITHUB_REPOSITORY ?? "everything-project/everything-dev";
  const image = flag("--image") ?? process.env.BOS_IMAGE ?? `ghcr.io/${repository.toLowerCase()}`;
  const expectDigest = flag("--expect-digest");
  const account = flag("--account") ?? process.env.BOS_ACCOUNT ?? "dev.everything.near";
  const gateway = flag("--gateway") ?? process.env.BOS_GATEWAY ?? "everything.dev";
  const npmPackage = flag("--package") ?? "everything-dev";
  const distTag = flag("--dist-tag") ?? distTagFor(version);

  if (adoptionOnly) {
    await adoptionMain({
      account,
      gateway,
      budgetMs: Number(flag("--budget-ms") ?? 10 * 60_000),
      intervalMs: Number(flag("--interval-ms") ?? 15_000),
    });
    return;
  }

  if (pointerDigest) {
    console.log(`digest=${await readPointerDigest(fetch, account, gateway)}`);
    return;
  }

  if (pointerAudit) {
    await pointerAuditMain({ account, gateway, expect: flag("--expect") ?? "" });
    return;
  }

  const plan = [
    `npm dist-tag ${npmPackage}@${distTag} == ${version}`,
    `pointer apps/${account}/${gateway}/manifest.json version == ${version}`,
    `version record apps/${account}/${gateway}/versions/${version}.json digest == pointer digest`,
    `image ${image}:v${version} digest == ${expectDigest ?? "<--expect-digest>"}`,
    `release record v${version} exists with all starter-lock assets`,
  ];
  if (dryRun) {
    console.log(
      `train invariant (${version}) — would compare:\n` +
        plan.map((line) => `  ${line}`).join("\n"),
    );
    return;
  }
  if (!expectDigest) {
    console.error(
      "::error::--expect-digest is required (the image job's digest output). " +
        "usage: node scripts/train-invariant.mjs --version <v> --image <host/owner/repo> " +
        "--expect-digest sha256:... [--account A] [--gateway G] [--package everything-dev] [--dry-run]" +
        " | node scripts/train-invariant.mjs --adoption-only [--account A] [--gateway G] [--budget-ms N] [--interval-ms N]" +
        " | node scripts/train-invariant.mjs --pointer-digest [--account A] [--gateway G]" +
        " | node scripts/train-invariant.mjs --pointer-audit --expect <pre-deploy configDigest|none> [--account A] [--gateway G]",
    );
    process.exit(1);
  }
  if (!/^sha256:[a-f0-9]{64}$/.test(expectDigest)) {
    console.error(`::error::--expect-digest is not a docker digest: ${expectDigest}`);
    process.exit(1);
  }

  console.log(
    `train invariant (${version}) — comparing:\n${plan.map((line) => `  ${line}`).join("\n")}`,
  );

  const failures = [];

  const npm = await npmLeg(fetch, npmPackage, version, distTag);
  console.log(`  ${npm.ok ? "✓" : "✗"} npm: ${npm.detail}`);
  if (!npm.ok) failures.push(`npm: ${npm.detail}`);

  const pointer = await pointerLeg(fetch, account, gateway, version);
  console.log(`  ${pointer.ok ? "✓" : "✗"} pointer: ${pointer.detail}`);
  if (!pointer.ok) failures.push(`pointer: ${pointer.detail}`);

  const slot =
    pointer.digest === undefined
      ? {
          ok: false,
          detail: "pointer carries no digest — cannot verify the slot readback",
        }
      : await slotLeg(fetch, account, gateway, version, pointer.digest);
  console.log(`  ${slot.ok ? "✓" : "✗"} slot: ${slot.detail}`);
  if (!slot.ok) failures.push(`slot: ${slot.detail}`);

  let imageResult;
  try {
    imageResult = await imageLeg(fetch, image, `v${version}`, expectDigest);
  } catch (error) {
    imageResult = { ok: false, detail: String(error) };
  }
  console.log(`  ${imageResult.ok ? "✓" : "✗"} image: ${imageResult.detail}`);
  if (!imageResult.ok) failures.push(`image: ${imageResult.detail}`);

  const record = await releaseRecordLeg(
    fetch,
    repository,
    version,
    process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN,
  );
  console.log(`  ${record.ok ? "✓" : "✗"} release record: ${record.detail}`);
  if (!record.ok) failures.push(`release record: ${record.detail}`);

  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`::error::train invariant: ${failure}`);
    }
    console.error(
      "::error::the release surfaces disagree — npm, pointer, versioned slot, image digest, and " +
        "the release record must name the same release. Recovery is re-dispatch from HEAD " +
        "(every leg reconciles its own store and is idempotent); never hand-pin the drifting surface.",
    );
    process.exit(1);
  }
  console.log(
    "✓ train invariant green — npm, pointer, versioned slot, image digest, and the release record name the same release",
  );
}

const isMain =
  process.argv[1] !== undefined &&
  (await import("node:url")).pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  main().catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
