import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Effect, Schema } from "effect";
import { MISSING_CONFIG_MESSAGE } from "../config";
import type { TypesPublishResult } from "../contract";
import { PreflightService } from "../services/deploy/deps";
import { preflightPublish, publishTarget } from "../services/deploy/preflight";
import { ResolutionSessionService } from "../services/resolution/session";
import {
  planTypePublish,
  submitTypeWrites,
  type TypePublishError,
} from "../services/schema-artifacts/publish";
import type { BosBuilder } from "./shared";

type Failure = TypesPublishResult & { status: "error" };

const failure = (error: string, account?: string): Failure => ({
  status: "error",
  types: [],
  error,
  ...(account === undefined ? {} : { account }),
});

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

const describePlanError = (error: TypePublishError): string =>
  [
    `${error.id === undefined ? "" : `${error.id} `}${error.detail}`,
    ...(error.violations ?? []).map((v) => `  ${v.path}: ${v.reason}`),
  ].join("\n");

const loadSchemas = (file: string) =>
  Effect.tryPromise({
    try: async () => {
      const module = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
      return Object.values(module).filter((value): value is Schema.Top => Schema.isSchema(value));
    },
    catch: (cause) => failure(`could not load ${file}: ${messageOf(cause)}`),
  });

export function registerTypesPublish(builder: BosBuilder) {
  return {
    typesPublish: builder.typesPublish.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      if (!session?.config) return failure(MISSING_CONFIG_MESSAGE);
      const bosConfig = session.config;
      const { account, gateway } = publishTarget(bosConfig, input.env);
      if (!gateway) return failure("authored config must define domain to publish", account);
      const registryOpts = input.registry === undefined ? undefined : { registry: input.registry };

      const run = Effect.gen(function* () {
        const schemas = yield* loadSchemas(resolve(session.root, input.file));
        const plan = yield* planTypePublish({ schemas, account, gateway, ...registryOpts }).pipe(
          Effect.mapError((error) => failure(describePlanError(error), account)),
        );
        const types = [...plan.types];
        if (input.dryRun) return { status: "dry-run" as const, account, types };
        if (plan.writes.length === 0) return { status: "unchanged" as const, account, types };

        const preflightDeps = yield* PreflightService;
        const preflight = yield* Effect.promise(() =>
          preflightPublish(
            {
              bosConfig,
              configDir: session.root,
              env: input.env,
              build: false,
              dryRun: false,
              packages: "all",
              network: input.network,
              privateKey: input.privateKey,
              registry: input.registry,
            },
            preflightDeps,
          ),
        );
        if (preflight.kind !== "ready") {
          return yield* Effect.fail(
            failure(preflight.kind === "error" ? preflight.error : "preflight ran dry", account),
          );
        }
        const { signing, network, registryNamespace: contract } = preflight.plan;
        const submitted = yield* submitTypeWrites({
          writes: plan.writes,
          signing,
          account,
          contract,
          network,
          configDir: session.root,
          ...(input.privateKey === undefined ? {} : { privateKey: input.privateKey }),
          ...registryOpts,
        }).pipe(Effect.mapError((error) => failure(describePlanError(error), account)));
        return {
          status: "published" as const,
          account,
          types,
          ...submitted,
        };
      });

      return yield* run.pipe(Effect.catch((error) => Effect.succeed(error)));
    }),
  };
}
