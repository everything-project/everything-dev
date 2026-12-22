import { Effect, Layer, type Scope } from "effect";
import { wireClient } from "./carriers";
import { gateCompat } from "./compat";
import { type ComposeError, ConfigInvalid, RegistryUntrusted, type WireInternal } from "./errors";
import { effectClient } from "./lift";
import type { ModuleTag } from "./module-tag";
import {
  coordinateOf,
  httpRegistry,
  type ModuleCoordinate,
  type ModuleRecord,
  type RegistryPort,
  resolveRecord,
} from "./record";
import { announceUrl, nodeSpawn, type SpawnPort } from "./spawn";

export interface Placement {
  readonly tag: ModuleTag<any>;
  readonly kind: "wire" | "program";
  readonly pin?: string;
  readonly url?: string;
  readonly apiKey?: string;
  readonly main?: string;
  readonly database?: { readonly url?: string };
  readonly env?: Readonly<Record<string, string>>;
}

export const wire = (
  tag: ModuleTag<any>,
  opts: { pin?: string; url?: string; apiKey?: string } = {},
): Placement => ({ tag, kind: "wire", ...opts });

export const program = (
  tag: ModuleTag<any>,
  opts: {
    pin?: string;
    main?: string;
    database?: { url?: string };
    env?: Record<string, string>;
  } = {},
): Placement => ({ tag, kind: "program", ...opts });

type PlacementInput = ModuleTag<any> | Placement;

type TagOf<V extends PlacementInput> =
  V extends ModuleTag<infer S> ? ModuleTag<S> : V extends Placement ? V["tag"] : never;

type TagsOf<E extends Record<string, PlacementInput>> = TagOf<E[keyof E]>;

export interface ComposeSpec<E extends Record<string, PlacementInput>> {
  /** A port, or a base URL for the built-in HTTP adapter. Default: `EVERY_REGISTRY_URL`. */
  readonly registry?: RegistryPort | string;
  /** The program-carrier seam; defaults to the node child-process carrier. */
  readonly spawn?: SpawnPort;
  readonly modules: E;
}

const resolveRegistryPort = (
  registry: RegistryPort | string | undefined,
): Effect.Effect<RegistryPort, ConfigInvalid> => {
  if (typeof registry === "string") return Effect.succeed(httpRegistry(registry));
  if (registry) return Effect.succeed(registry);
  const fromEnv = process.env.EVERY_REGISTRY_URL;
  if (fromEnv) return Effect.succeed(httpRegistry(fromEnv));
  return Effect.fail(
    new ConfigInvalid({
      reason:
        "no registry — pass `registry` (a RegistryPort or base URL) or set EVERY_REGISTRY_URL",
    }),
  );
};

const isPlacement = (input: PlacementInput): input is Placement =>
  typeof input === "object" && "kind" in input;

const checkProvides = (
  record: ModuleRecord,
  tag: ModuleTag<any>,
  ref: string,
): Effect.Effect<void, RegistryUntrusted> => {
  if (!record.provides.tagIds.includes(tag.key)) {
    return Effect.fail(
      new RegistryUntrusted({
        ref,
        reason: `record provides ${record.provides.tagIds.join(", ")} but the imported tag is ${tag.key} — a stale or spoofed generated package`,
      }),
    );
  }
  return Effect.void;
};

const resolveBaseUrl = (
  placement: Placement,
  record: ModuleRecord,
  spawnPort: SpawnPort,
): Effect.Effect<string, RegistryUntrusted | WireInternal, Scope.Scope> => {
  if (placement.kind === "wire") {
    const hosted = placement.url ?? record.placement.hostedUrl;
    if (!hosted) {
      return Effect.fail(
        new RegistryUntrusted({
          ref: placement.tag.key,
          reason: "record names no hosted placement — compose it program() instead",
        }),
      );
    }
    return Effect.succeed(hosted);
  }
  const main = placement.main ?? record.program?.entry;
  if (!main) {
    return Effect.fail(
      new RegistryUntrusted({
        ref: placement.tag.key,
        reason:
          "record names no program entry — the dual-entry build lands with every-remote's program section; pass main explicitly",
      }),
    );
  }
  const handle = spawnPort.spawn(main, {
    MODULE_DATABASE_URL: placement.database?.url ?? "",
    ...placement.env,
  });
  return Effect.gen(function* () {
    yield* Effect.addFinalizer(() => Effect.promise(() => handle.kill()));
    return yield* announceUrl(handle);
  });
};

const entryLayer = <Tag extends ModuleTag<any>>(
  input: PlacementInput,
  spec: { readonly registry?: RegistryPort | string; readonly spawn?: SpawnPort },
): Layer.Layer<Tag, ComposeError> => {
  const placement = isPlacement(input) ? input : ({ tag: input, kind: "wire" } as Placement);
  return Layer.effect(
    placement.tag,
    Effect.gen(function* () {
      const port = yield* resolveRegistryPort(spec.registry);
      const coordinate: ModuleCoordinate = yield* coordinateOf(placement.tag.key);
      const ref = `${placement.tag.key}@${placement.pin ?? "latest"}`;

      const record = yield* resolveRecord(port, coordinate, placement.pin);
      yield* gateCompat(ref, record.compat);
      yield* checkProvides(record, placement.tag, ref);

      const baseUrl = yield* resolveBaseUrl(placement, record, spec.spawn ?? nodeSpawn);
      const client = yield* wireClient(baseUrl, {
        expectedContractHash: record.contractHash,
        apiKey: placement.apiKey,
      });
      return effectClient(client);
    }),
  ) as unknown as Layer.Layer<Tag, ComposeError>;
};

export const compose = <E extends Record<string, PlacementInput>>(
  spec: ComposeSpec<E>,
): Layer.Layer<TagsOf<E>, ComposeError> => {
  const layers = Object.values(spec.modules).map((input) => entryLayer(input, spec));
  return Layer.mergeAll(
    ...(layers as [Layer.Layer<any, ComposeError>, ...Layer.Layer<any, ComposeError>[]]),
  ) as Layer.Layer<TagsOf<E>, ComposeError>;
};
