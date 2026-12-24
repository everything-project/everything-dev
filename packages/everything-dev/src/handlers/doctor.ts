import process from "node:process";
import { Effect } from "effect";
import type { DoctorResult } from "../contract";
import {
  type CompositionVerdict,
  checkComposition,
  declareChecker,
} from "../services/composition/verdict";
import { devUiCoherenceChecks, devVersionConflictChecks } from "../services/dev/coherence";
import { doctorReport } from "../services/diagnostics/doctor";
import { ResolutionSessionService } from "../services/resolution/session";
import type { BosBuilder } from "./shared";

export function registerDoctor(builder: BosBuilder) {
  return {
    doctor: builder.doctor.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const projectDir = session?.root ?? process.cwd();
      const rawExtends = session?.rawConfig?.extends;
      const runtime = session?.runtime;
      const verdict = yield* runtime
        ? checkComposition("audit", [
            declareChecker(
              "declared-version-coherence",
              "boot",
              Effect.sync(() => [
                ...devUiCoherenceChecks(runtime),
                ...devVersionConflictChecks(runtime),
              ]),
            ),
          ])
        : Effect.succeed<CompositionVerdict>({ coherent: true, checks: [] });

      return yield* Effect.tryPromise({
        try: async (): Promise<DoctorResult> => {
          const report = await doctorReport({
            projectDir,
            identity: session
              ? {
                  ...(typeof rawExtends === "string" ? { extends: rawExtends } : {}),
                  ...(session.config?.account ? { account: session.config.account } : {}),
                  ...(session.config?.domain ? { domain: session.config.domain } : {}),
                  ...(session.config?.title ? { title: session.config.title } : {}),
                  ...(session.config?.release ? { release: session.config.release } : {}),
                }
              : null,
            tail: input.tail,
            browser: input.browser,
            timeoutMs: input.timeoutMs,
            url: input.url,
            resolutionWarnings: session ? [...session.warnings] : [],
            verdict,
          });

          const serving = report.serving;
          return {
            status: "ok" as const,
            session: {
              live: report.session.live,
              ...(report.session.pid !== undefined ? { pid: report.session.pid } : {}),
              ...(report.session.ready !== undefined ? { ready: report.session.ready } : {}),
              ...(report.session.uptimeMs !== undefined
                ? { uptimeMs: report.session.uptimeMs }
                : {}),
              ...(report.session.hostOrigin ? { hostOrigin: report.session.hostOrigin } : {}),
              units: report.session.units.map((unit) => ({
                name: unit.name,
                port: unit.port,
                ready: unit.ready,
              })),
            },
            identity: report.identity,
            ...(report.origin
              ? { origin: { origin: report.origin.origin, source: report.origin.source } }
              : {}),
            ...(serving
              ? {
                  serving: serving.reachable
                    ? {
                        reachable: true,
                        origin: serving.origin,
                        verdict: serving.verdict,
                        pointerDigest: serving.version.pointerDigest ?? null,
                      }
                    : {
                        reachable: false,
                        origin: serving.origin,
                        detail: serving.detail,
                      },
                }
              : {}),
            slots: report.slots.map((slot) => ({
              key: slot.key,
              state: slot.state,
              ...(slot.serving !== null ? { serving: slot.serving } : {}),
              ...(slot.frozen !== null ? { frozen: slot.frozen } : {}),
            })),
            ...(report.routes.length > 0
              ? {
                  routes: report.routes.map((route) => ({
                    path: route.path,
                    owner: route.owner,
                    mount: route.mount,
                  })),
                }
              : {}),
            recentErrors: report.recentErrors.map((entry) => ({
              source: entry.source,
              line: entry.line,
              level: entry.level,
              timestamp: entry.timestamp,
            })),
            resolutionWarnings: [...report.resolutionWarnings],
            relayer: report.relayer.health,
            relayerNote: report.relayer.note,
            drift: report.drift.map((finding) => ({
              kind: finding.kind,
              detail: finding.detail,
            })),
            composition: {
              coherent: report.composition.coherent,
              checks: report.composition.checks.map((check) => ({ ...check })),
            },
            ...(report.browser ? { browser: report.browser } : {}),
          } satisfies DoctorResult;
        },
        catch: (error) => ({
          status: "error" as const,
          session: { live: false, units: [] },
          identity: {},
          slots: [],
          recentErrors: [],
          resolutionWarnings: [],
          relayer: null,
          relayerNote: null,
          drift: [],
          error: error instanceof Error ? error.message : String(error),
        }),
      }).pipe(Effect.catch((failure) => Effect.succeed(failure)));
    }),
  };
}
