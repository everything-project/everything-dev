import process from "node:process";
import { Effect } from "effect";
import type { SourcePushResult } from "../contract";
import { SessionStore } from "../services/auth/session-store";
import { parseSiteErrorDetail, SiteClient } from "../services/auth/site-client";
import { readSourceSnapshot } from "../services/deploy/source-snapshot";
import { ResolutionSessionService } from "../services/resolution/session";
import type { BosBuilder } from "./shared";

const readSourceSnapshotEffect = (configDir: string) =>
  Effect.promise(() => readSourceSnapshot(configDir)).pipe(
    Effect.catch((error: unknown) =>
      Effect.succeed({
        status: "error" as const,
        error: error instanceof Error ? error.message : String(error),
      }),
    ),
  );

/**
 * `bos source push` — the git-mirror adapter's manual path (ADR 0079
 * ticket 10): read the checkout's authored surface, put it as a
 * content-addressed source snapshot on the target runtime, print the
 * ContentRef. Builds take the ref; the checkout keeps its git flow.
 */
export function registerSource(builder: BosBuilder) {
  return {
    sourcePush: builder.sourcePush.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const sessions = yield* SessionStore;
      const siteClient = yield* SiteClient;

      const configDir = input.dir ?? session?.root ?? process.cwd();
      const credential = sessions.read(configDir)?.credential;
      if (!credential?.apiKey) {
        return { status: "error" as const, error: "No CLI credential — run `bos login` first" };
      }
      const siteUrl = input.site ?? credential.siteUrl;
      if (!siteUrl) {
        return {
          status: "error" as const,
          error: "No target runtime site — pass --site or re-run `bos login`",
        };
      }

      const account = session?.config?.account;
      const gateway = session?.config?.domain;
      if (!account || !gateway) {
        return {
          status: "error" as const,
          error: "No declared runtime identity — the authored config's account/domain are required",
        };
      }

      const snapshot = yield* readSourceSnapshotEffect(configDir);
      if ("status" in snapshot) return snapshot satisfies SourcePushResult;

      const response = yield* Effect.promise(() =>
        siteClient.rpcPost(
          siteUrl,
          "/api/rpc/hosting/source/put",
          {
            account,
            gateway,
            config: snapshot.config,
            files: snapshot.files,
          },
          undefined,
          { "x-api-key": credential.apiKey },
        ),
      );
      if (response.status !== 200) {
        const detail = parseSiteErrorDetail(response.status, response.json);
        return {
          status: "error" as const,
          error: detail ?? `The runtime refused the snapshot (${response.status})`,
        };
      }
      const envelope = response.json as { json?: Record<string, unknown> };
      const body = (envelope.json ?? envelope) as Record<string, unknown>;
      const ref = typeof body.ref === "string" ? body.ref : undefined;
      if (!ref) {
        return { status: "error" as const, error: "The runtime returned no ContentRef" };
      }
      return {
        status: "pushed" as const,
        ref,
        fileCount: typeof body.fileCount === "number" ? body.fileCount : undefined,
        totalBytes: typeof body.totalBytes === "number" ? body.totalBytes : undefined,
        unchanged: body.unchanged === true,
        siteUrl,
      } satisfies SourcePushResult;
    }),
  };
}
