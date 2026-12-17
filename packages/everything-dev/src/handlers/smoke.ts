import { Effect } from "effect";
import { runSmoke } from "../services/deploy/smoke";
import { runBrowserMountGate } from "../services/dev/browser-gate";
import { ResolutionSessionService } from "../services/resolution/session";
import type { BosBuilder } from "./shared";

export function registerSmoke(builder: BosBuilder) {
  return {
    smoke: builder.smoke.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;

      const gateOrigin = input.url;
      if (gateOrigin) {
        console.log(`smoke: browser mount gate against ${gateOrigin}`);
        const result = yield* Effect.tryPromise(() => runBrowserMountGate({ origin: gateOrigin }));
        if (result.status === "passed") {
          console.log(`smoke: ${result.detail}`);
          for (const line of result.consoleErrors ?? []) {
            console.log(`  ${line}`);
          }
          return {
            status: "ok" as const,
            summary: result.detail,
          };
        }
        if (result.status === "skipped") {
          return {
            status: "error" as const,
            error: `browser mount gate skipped: ${result.detail}`,
          };
        }
        for (const line of result.consoleErrors ?? []) {
          console.error(`  ${line}`);
        }
        return {
          status: "error" as const,
          error: `browser mount gate failed: ${result.detail}`,
        };
      }

      const account = input.account ?? session?.config?.account;
      const gateway = input.gateway ?? session?.config?.domain;

      const image = input.image;
      if (!image) {
        return {
          status: "error" as const,
          error:
            "smoke needs a target — pass --url <origin> for the browser mount gate against a running stack, or --image <ref> to boot the release image",
        };
      }

      console.log(`smoke: booting ${image} on :${input.port}`);
      const result = yield* Effect.tryPromise(() =>
        runSmoke({
          image,
          port: input.port,
          keep: input.keep,
          ...(account ? { account } : {}),
          ...(gateway ? { gateway } : {}),
          ...(input.apiDatabaseUrl ? { apiDatabaseUrl: input.apiDatabaseUrl } : {}),
          ...(input.authDatabaseUrl ? { authDatabaseUrl: input.authDatabaseUrl } : {}),
        }),
      );

      if (result.ok) {
        return {
          status: "ok" as const,
          image: result.image,
          summary: result.summary,
        };
      }
      return {
        status: "error" as const,
        image: result.image,
        ...(result.diagnosis ? { diagnosis: result.diagnosis } : {}),
        error: result.error,
      };
    }),
  };
}
