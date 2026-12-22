import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Layer } from "effect";
import { wireClient } from "./carriers";
import { effectClient, WireInternal } from "./lift";
import { fetchRecord, type ModuleRecord, RegistryUntrusted } from "./record";
import {
  compatSatisfied,
  CompatRefused,
  INSTALLED_EFFECT_VERSION,
  INSTALLED_ORPC_VERSION,
  type ModuleTag,
  type ShapeOf,
} from "./tag";

export interface WireEntry<S> {
  readonly kind: "wire";
  readonly tag: ModuleTag<S>;
  readonly source: string;
  readonly version?: string;
  readonly url?: string;
  readonly apiKey?: string;
}

export interface ProgramEntry<S> {
  readonly kind: "program";
  readonly tag: ModuleTag<S>;
  readonly source: string;
  readonly version?: string;
  readonly port: number;
  readonly main?: string;
  readonly database?: { readonly url?: string };
  readonly env?: Record<string, string>;
}

export type Entry<S> = WireEntry<S> | ProgramEntry<S>;

const entryOf = <S>(
  source: string,
  version: string | undefined,
): {
  wire: <S2>(
    tag: ModuleTag<S2>,
    opts?: { url?: string; apiKey?: string },
  ) => WireEntry<S2>;
  program: <S2>(
    tag: ModuleTag<S2>,
    opts: {
      port: number;
      main?: string;
      database?: { url?: string };
      env?: Record<string, string>;
    },
  ) => ProgramEntry<S2>;
} => ({
  wire: (tag, opts = {}) => ({ kind: "wire", tag, source, version, ...opts }),
  program: (tag, opts) => ({ kind: "program", tag, source, version, ...opts }),
});

/**
 * `module("near://alice/search").pin("^1.2.0").wire(Search)` — the pin
 * selects the immutable record; the tier selects the carrier. Tags come from
 * the generated `@registry/*` package, so the compose result is typed without
 * the consumer ever naming a type by hand.
 */
export const module = (source: string) => ({
  pin: (version?: string) => entryOf(source, version),
});

type TagsOf<E extends Record<string, Entry<any>>> = {
  [K in keyof E]: E[K]["tag"];
}[keyof E];

export interface Composed<E extends Record<string, Entry<any>>> {
  readonly layer: Layer.Layer<TagsOf<E>>;
  readonly tags: { [K in keyof E]: E[K]["tag"] };
  readonly close: () => Promise<void>;
}

const protoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const gateCompat = (record: ModuleRecord, ref: string): void => {
  const gates: Array<[string, string, string]> = [
    ["effect", INSTALLED_EFFECT_VERSION, record.compat.effect],
    ["orpc", INSTALLED_ORPC_VERSION, record.compat.orpc],
  ];
  for (const [dependency, installed, required] of gates) {
    if (!compatSatisfied(installed, required)) {
      throw new CompatRefused({
        ref,
        dependency,
        installed,
        required,
      });
    }
  }
};

const checkProvides = (record: ModuleRecord, tag: ModuleTag<any>, ref: string): void => {
  if (!record.provides.tagIds.includes(tag.key)) {
    throw new RegistryUntrusted({
      ref,
      reason: `record provides ${record.provides.tagIds.join(", ")} but the imported tag is ${tag.key} — a stale or spoofed generated package`,
    });
  }
};

const waitForHealth = async (url: string): Promise<void> => {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new WireInternal({ cause: `module at ${url} never became healthy` });
};

const spawnProgram = (
  key: string,
  entry: ProgramEntry<any>,
  record: ModuleRecord,
): { url: Promise<string>; child: ChildProcess } => {
  const main = entry.main ?? record.program?.entry;
  if (!main) {
    throw new RegistryUntrusted({
      ref: `${entry.source}@${entry.version ?? "latest"}`,
      reason: "record names no program entry and the entry overrides none — the program tier needs the dual-entry build",
    });
  }
  const port = entry.port;
  const child = spawn(
    process.execPath,
    ["--import", "tsx", main],
    {
      cwd: protoRoot,
      env: {
        ...process.env,
        MODULE_PORT: String(port),
        MODULE_DATABASE_URL: entry.database?.url ?? "",
        ...entry.env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const forward = (chunk: Buffer) =>
    process.stdout.write(`[${key}] ${chunk.toString()}`);
  child.stdout?.on("data", forward);
  child.stderr?.on("data", forward);

  const url = waitForHealth(`http://127.0.0.1:${port}`).then(
    () => `http://127.0.0.1:${port}`,
  );
  return { url, child };
};

export const compose = async <
  E extends Record<string, Entry<any>>,
>(config: {
  registryUrl: string;
  modules: E;
}): Promise<Composed<E>> => {
  const layers: Layer.Layer<any, never, never>[] = [];
  const children: ChildProcess[] = [];
  const tags = {} as { [K in keyof E]: E[K]["tag"] };

  for (const [key, entry] of Object.entries(config.modules)) {
    const ref = `${entry.source}@${entry.version ?? "latest"}`;
    const record = await fetchRecord(config.registryUrl, entry.source, entry.version);
    gateCompat(record, ref);
    checkProvides(record, entry.tag, ref);

    let baseUrl: string;
    if (entry.kind === "wire") {
      const hosted = entry.url ?? record.placement.hostedUrl;
      if (!hosted) {
        throw new RegistryUntrusted({
          ref,
          reason: "record names no hosted placement — compose it .program() instead",
        });
      }
      baseUrl = hosted;
    } else {
      const { url, child } = spawnProgram(key, entry, record);
      children.push(child);
      baseUrl = await url;
    }

    const client = await wireClient(baseUrl, {
      expectedContractHash: record.contractHash,
      apiKey: entry.kind === "wire" ? entry.apiKey : undefined,
    });
  layers.push(
    Layer.succeed(
      entry.tag as never,
      effectClient(client) as never,
    ),
  );
    (tags as Record<string, unknown>)[key] = entry.tag;
  }

  return {
    layer: Layer.mergeAll(
      ...(layers as [Layer.Layer<any>, ...Layer.Layer<any>[]]),
    ) as Layer.Layer<TagsOf<E>>,
    tags,
    close: () =>
      Promise.all(
        children.map(
          (child) =>
            new Promise<void>((done) => {
              if (child.exitCode !== null || child.signalCode !== null) {
                done();
                return;
              }
              child.once("exit", () => done());
              child.kill("SIGTERM");
              setTimeout(() => child.kill("SIGKILL"), 2000).unref();
            }),
        ),
      ).then(() => undefined),
  };
};
