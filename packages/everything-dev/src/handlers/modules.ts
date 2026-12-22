import { Effect } from "effect";
import { parseModuleRef, resolveRecord } from "every-plugin/standalone";
import type { ModulesGetResult, ModulesListItem, ModulesListResult } from "../contract";
import {
  fetchModulesManifest,
  listModulesIndex,
  type ModulesReadOptions,
  modulesRegistryPort,
} from "../services/registry/modules";
import { addModule } from "../services/registry/modules-add";
import type { BosBuilder } from "./shared";

const readOptions = (input: {
  network?: "mainnet" | "testnet";
  registry?: string;
}): ModulesReadOptions => ({
  network: input.network,
  registry: input.registry,
});

const messageOf = (error: unknown): string => {
  const tagged = error as {
    _tag?: string;
    reason?: string;
    registry?: string;
    key?: string;
    cause?: unknown;
    message?: string;
    ref?: string;
  };
  if (tagged.reason) return tagged.reason;
  if (tagged.cause !== undefined && tagged.cause !== null) {
    const inner =
      typeof tagged.cause === "object" && tagged.cause !== null
        ? (() => {
            const t = tagged.cause as {
              _tag?: string;
              key?: string;
              reason?: string;
              message?: string;
            };
            if (t.reason) return t.reason;
            if (t.message) return t.message;
            if (t.key) return `${t._tag ?? "error"} (${t.key})`;
            return JSON.stringify(tagged.cause);
          })()
        : String(tagged.cause);
    const label = [tagged._tag, tagged.registry].filter(Boolean).join(" — ");
    return `${label || "error"}: ${inner}`;
  }
  if (tagged.ref) return `not a bos module reference: ${tagged.ref}`;
  return tagged.message ?? String(error);
};

export function registerModules(builder: BosBuilder) {
  return {
    modulesList: builder.modulesList.effect(function* (_opts, input) {
      const network = input.network ?? "mainnet";
      const outcome = yield* Effect.tryPromise({
        try: async () => ({
          data: await listModulesIndex({
            ...readOptions(input),
            limit: input.limit ?? 200,
          }),
          network,
        }),
        catch: (error) => ({
          data: [] as ModulesListItem[],
          network,
          error: error instanceof Error ? error.message : String(error),
        }),
      });
      const needle = input.q?.toLowerCase();
      const data = needle
        ? outcome.data.filter(
            (entry) =>
              entry.name.toLowerCase().includes(needle) ||
              entry.account.toLowerCase().includes(needle),
          )
        : outcome.data;
      return { ...outcome, data };
    }),

    modulesAdd: builder.modulesAdd.effect(function* (_opts, input) {
      return yield* Effect.tryPromise({
        try: async () => {
          const outcome = await addModule(input.ref, {
            network: input.network,
            registry: input.registry,
          });
          return {
            installed: true,
            ref: input.ref,
            name: `${outcome.coordinate.account}/${outcome.coordinate.name}`,
            packageDir: outcome.packageDir,
            version: outcome.version,
            tagIds: [...outcome.tagIds],
            contractHash: outcome.contractHash,
          };
        },
        catch: (cause) => {
          const tagged = cause as {
            reason?: string;
            cause?: { reason?: string; message?: string };
            message?: string;
          };
          return {
            installed: false,
            ref: input.ref,
            error:
              tagged.cause?.reason ??
              tagged.cause?.message ??
              tagged.reason ??
              tagged.message ??
              String(cause),
          };
        },
      });
    }),

    modulesGet: builder.modulesGet.effect(function* (_opts, input) {
      let coordinate: { account: string; name: string };
      let pin: string | undefined;
      try {
        const parsed = parseModuleRef(input.ref);
        coordinate = parsed.coordinate;
        pin = parsed.pin;
      } catch (error) {
        return { found: false, ref: input.ref, error: messageOf(error) };
      }

      const record = yield* Effect.tryPromise({
        try: async () => {
          const port = modulesRegistryPort(readOptions(input));
          return await Effect.runPromise(resolveRecord(port, coordinate, pin));
        },
        catch: (cause) => ({ found: false, ref: input.ref, error: messageOf(cause) }),
      });

      const manifest = yield* Effect.tryPromise({
        try: () => fetchModulesManifest(coordinate, readOptions(input)),
        catch: (cause) => ({ found: false, ref: input.ref, error: messageOf(cause) }),
      });

      const verified =
        manifest?.records[record.version] !== undefined && manifest.latest !== undefined;

      return {
        found: true,
        ref: input.ref,
        account: coordinate.account,
        name: coordinate.name,
        version: record.version,
        description: record.description,
        contractHash: record.contractHash,
        provides: record.provides.tagIds,
        requires: record.requires,
        compatEffect: record.compat.effect,
        compatOrpc: record.compat.orpc,
        hostedUrl: record.placement.hostedUrl,
        digestVerified: verified,
      } satisfies ModulesGetResult;
    }),
  };
}
