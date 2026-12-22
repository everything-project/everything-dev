import { Effect } from "effect";
import { runSmoke } from "../services/deploy/smoke";
import { runBrowserMountGate } from "../services/dev/browser-gate";
import { ResolutionSessionService } from "../services/resolution/session";
import type { BosBuilder } from "./shared";

export function registerSmoke(builder: BosBuilder) {
  return {
    /**
     * Prints its target line mid-flow on purpose: the gate and the image boot
     * each block for minutes, and the operator needs to know what is running.
     * Outcome lines ride the result as notices (#1635).
     */
    smoke: builder.smoke.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;

      const gateOrigin = input.url;
      if (gateOrigin) {
        console.log(`smoke: browser mount gate against ${gateOrigin}`);
        const result = yield* Effect.tryPromise(() => runBrowserMountGate({ origin: gateOrigin }));
        const consoleNotes = (result.consoleErrors ?? []).map((line) => `  ${line}`);
        if (result.status === "passed") {
          return {
            status: "ok" as const,
            summary: result.detail,
            notices: consoleNotes,
          };
        }
        if (result.status === "skipped") {
          return {
            status: "error" as const,
            error: `browser mount gate skipped: ${result.detail}`,
          };
        }
        return {
          status: "error" as const,
          error: `browser mount gate failed: ${result.detail}`,
          notices: consoleNotes,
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
