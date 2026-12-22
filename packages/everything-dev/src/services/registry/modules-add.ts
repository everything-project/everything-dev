import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Data, Effect } from "effect";
import {
  type ModuleCoordinate,
  parseModuleRef,
  type RegistryPort,
  resolveRecord,
} from "every-plugin/standalone";
import { fetchRaw } from "../../utils/http-client";
import { type ModulesReadOptions, modulesRegistryPort } from "./modules";

export interface AddOptions {
  readonly registry?: string;
  readonly network?: "mainnet" | "testnet";
  readonly fetchImpl?: typeof fetch;
  /** Install root — defaults to `node_modules` under cwd. */
  readonly modulesDir?: string;
}

export interface AddResult {
  readonly coordinate: ModuleCoordinate;
  readonly version: string;
  readonly packageDir: string;
  readonly tagIds: readonly string[];
  readonly contractHash: string;
  readonly dtsSri: string;
}

export class AddRefused extends Data.TaggedError("AddRefused")<{
  readonly ref: string;
  readonly reason: string;
}> {}

const messageOf = (error: unknown): string => {
  const tagged = error as {
    reason?: string;
    registry?: string;
    key?: string;
    cause?: unknown;
    message?: string;
    _tag?: string;
  };
  if (tagged.reason) return tagged.reason;
  const inner =
    typeof tagged.cause === "object" && tagged.cause !== null
      ? ((tagged.cause as { message?: string }).message ?? String(tagged.cause))
      : tagged.cause !== undefined
        ? String(tagged.cause)
        : undefined;
  const label = [tagged._tag, tagged.registry ?? tagged.key].filter(Boolean).join(" — ");
  return inner !== undefined
    ? `${label || tagged._tag || "error"}: ${inner}`
    : (tagged.message ?? String(error));
};

const sriMatches = (sri: string, bytes: string): boolean => {
  const match = /^sha384-([A-Za-z0-9+/=]+)$/.exec(sri);
  if (!match) return false;
  const expected = Buffer.from(match[1]!, "base64");
  const actual = createHash("sha384").update(bytes).digest();
  return expected.equals(actual);
};

const embeddedHashOf = (dts: string): string | null => {
  const match = /contractHash:\s*"([0-9a-f]{64})"/.exec(dts);
  return match ? match[1]! : null;
};

const tagIdsOf = (dts: string): string[] =>
  [...dts.matchAll(/tagFor(?:<[^>]*>)?\("([^"]+)"\)/g)].map((match) => match[1]!);

const tagNameOf = (tagId: string): string => tagId.split("/").at(-1) ?? "Module";

const fetchArtifact = async (url: string, opts?: ModulesReadOptions): Promise<string | null> => {
  const response = opts?.fetchImpl
    ? await opts.fetchImpl(url, { headers: { accept: "application/octet-stream" } })
    : await fetchRaw(url, { headers: { accept: "application/octet-stream" } });
  if (!response.ok) return null;
  return await response.text();
};

/**
 * `bos modules add` — the install half of the ADR 0085 contract: resolve the
 * record (digest-verified), fetch the prebuilt `.d.ts` from the record's
 * pinned slot + version dir, verify its SRI, its embedded `contractHash`,
 * and its tag ids against `provides` — then write
 * `node_modules/@registry/<publisher>__<name>/`. Install, not regenerate.
 */
export const addModule = async (ref: string, opts: AddOptions = {}): Promise<AddResult> => {
  const parsed = parseModuleRef(ref);
  const { account, name } = parsed.coordinate;
  const readOpts: ModulesReadOptions = {
    network: opts.network,
    registry: opts.registry,
    fetchImpl: opts.fetchImpl,
  };

  const port: RegistryPort = modulesRegistryPort(readOpts);
  const record = await Effect.runPromise(resolveRecord(port, parsed.coordinate, parsed.pin)).catch(
    (cause: unknown) => {
      throw new AddRefused({ ref, reason: messageOf(cause) });
    },
  );

  const slot = record.slot;
  const dir = record.dir;
  if (!slot || !dir) {
    throw new AddRefused({
      ref,
      reason:
        "the record carries no artifact location — this version was published without the dual-entry build",
    });
  }
  const dtsSri = record.dts;
  if (!dtsSri) {
    throw new AddRefused({ ref, reason: "the record pins no dts artifact" });
  }

  const artifactUrl =
    `${slot.origin}/bundles/${account}/${slot.gateway}` +
    `/${slot.workspace}/${dir}/module/index.d.ts`;
  const dtsBytes = await fetchArtifact(artifactUrl, readOpts);
  if (dtsBytes === null) {
    throw new AddRefused({
      ref,
      reason: `the dts artifact does not serve at ${artifactUrl}`,
    });
  }
  if (!sriMatches(dtsSri, dtsBytes)) {
    throw new AddRefused({
      ref,
      reason: `dts SRI mismatch — the served bytes do not match the record's pin (${dtsSri.slice(0, 24)}…)`,
    });
  }
  const embedded = embeddedHashOf(dtsBytes);
  if (embedded === null) {
    throw new AddRefused({
      ref,
      reason:
        "the emitted index.d.ts carries no embedded contractHash — regenerate with every-plugin build",
    });
  }
  if (embedded !== record.contractHash) {
    throw new AddRefused({
      ref,
      reason: `contractHash drift — the dts embeds ${embedded.slice(0, 16)}… but the record pins ${record.contractHash.slice(0, 16)}…`,
    });
  }
  const exported = tagIdsOf(dtsBytes);
  const undeclared = exported.filter((tagId) => !record.provides.tagIds.includes(tagId));
  if (undeclared.length > 0) {
    throw new AddRefused({
      ref,
      reason: `the dts exports tag ids the record does not declare: ${undeclared.join(", ")}`,
    });
  }

  const modulesDir = opts.modulesDir ?? path.join(process.cwd(), "node_modules");
  const packageDir = path.join(modulesDir, "@registry", `${account}__${name}`);
  fs.mkdirSync(packageDir, { recursive: true });

  fs.writeFileSync(
    path.join(packageDir, "package.json"),
    `${JSON.stringify(
      {
        name: `@registry/${account}__${name}`,
        version: record.version,
        private: true,
        type: "module",
        description:
          "Installed by `bos modules add` — the record's prebuilt types + the tag stubs.",
        exports: { ".": { types: "./index.d.ts", default: "./index.js" } },
      },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(path.join(packageDir, "index.d.ts"), dtsBytes);
  fs.writeFileSync(
    path.join(packageDir, "index.js"),
    [
      'import { tagFor } from "every-plugin/standalone";',
      "",
      ...record.provides.tagIds.map(
        (tagId) => `export const ${tagNameOf(tagId)} = tagFor("${tagId}");`,
      ),
      "",
    ].join("\n"),
  );

  return {
    coordinate: parsed.coordinate,
    version: record.version,
    packageDir,
    tagIds: record.provides.tagIds,
    contractHash: record.contractHash,
    dtsSri,
  };
};
