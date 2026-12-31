import { Effect, Result } from "effect";
import { DevFlowService } from "../services/dev/flow";
import { chainHeadPinLagNotice } from "../services/platform/manifest";
import {
  auditSessionComposition,
  type CompositionAuditLine,
} from "../services/resolution/composition-audit";
import { ResolutionSessionService } from "../services/resolution/session";
import type { BosBuilder } from "./shared";

const renderAuditLines = (lines: readonly CompositionAuditLine[]): string[] => {
  const rendered: string[] = [];
  const divergences = lines.filter((line) => line.kind !== "uncomposed");
  const notes = lines.filter((line) => line.kind === "uncomposed");
  if (divergences.length > 0) {
    rendered.push(
      `\n  ${divergences.length} release-composition divergence(s) in the composition:`,
    );
    for (const line of divergences) {
      rendered.push(`  - ${line.message}`);
    }
    rendered.push("\n  The runtime survived on its pinned bytes — realign before shipping.\n");
  }
  if (notes.length > 0) {
    rendered.push(
      `\n  ${notes.length} recorded remote(s) this config does not compose (informational):`,
    );
    for (const line of notes) {
      rendered.push(`  - ${line.message}`);
    }
    rendered.push("");
  }
  return rendered;
};

export function registerDev(builder: BosBuilder) {
  return {
    dev: builder.dev.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const flow = yield* DevFlowService;
      const result = yield* flow.dev(session, input);
      const notices: string[] = [];
      if (result.status === "started" && session) {
        const pinLag = chainHeadPinLagNotice(
          session.releaseManifest?.frameworkVersion,
          session.rawConfig?.release,
        );
        if (pinLag) notices.push(`\n  ${pinLag}\n`);
        const audit = yield* Effect.result(
          Effect.tryPromise({
            try: () => auditSessionComposition(session),
            catch: (error) => new Error(error instanceof Error ? error.message : String(error)),
          }),
        );
        if (Result.isFailure(audit)) {
          notices.push(
            `\n  … composition audit skipped — ${audit.failure.message} (the stack itself is unaffected)\n`,
          );
        } else if (audit.success.length > 0) {
          notices.push(...renderAuditLines(audit.success));
        }
      }
      return { ...result, notices: [...(result.notices ?? []), ...notices] };
    }),

    start: builder.start.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const flow = yield* DevFlowService;
      return yield* flow.start(session, input);
    }),
  };
}
