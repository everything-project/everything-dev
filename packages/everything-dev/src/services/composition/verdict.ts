import { Effect } from "effect";

/**
 * The composition verdict (ADR 0084): the one record every composition
 * requirement check emits, and the one walker that joins them. Violations
 * are data — a violated requirement is a finding a surface renders; a
 * checker that itself crashes is not a finding: the walker records it as a
 * `skipped` check with the crash detail and turns the verdict red, mirroring
 * the formal program's rule that infrastructure failure is red, never a
 * finding. Requirement ids are guarantee-ledger row names
 * (`docs/agents/guarantees.md`); surfaces cite the row's tier when they
 * render.
 */

type CheckPlane = "boot" | "load" | "publish" | "serve" | "audit";

const planeOrder: Record<CheckPlane, number> = {
  boot: 0,
  load: 1,
  publish: 2,
  serve: 3,
  audit: 4,
};

type RequirementVerdict = "holds" | "violated" | "skipped";

interface CheckSubject {
  readonly kind: "composition" | "slot" | "remote" | "dependency" | "route" | "file";
  readonly id: string;
}

export interface RequirementCheck {
  readonly requirement: string;
  readonly plane: CheckPlane;
  readonly verdict: RequirementVerdict;
  readonly subject?: CheckSubject;
  readonly expected?: string;
  readonly actual?: string;
  readonly remediation?: string;
  /** The checker's crash detail — present only on `skipped` records. */
  readonly detail?: string;
}

export interface CompositionVerdict {
  readonly coherent: boolean;
  readonly checks: readonly RequirementCheck[];
}

export interface CompositionChecker {
  readonly requirement: string;
  readonly plane: CheckPlane;
  readonly checks: Effect.Effect<readonly RequirementCheck[], unknown>;
}

export const checkComposition = (
  depth: CheckPlane,
  checkers: readonly CompositionChecker[],
): Effect.Effect<CompositionVerdict, never> =>
  Effect.gen(function* () {
    const ceiling = planeOrder[depth];
    const selected = checkers.filter((checker) => planeOrder[checker.plane] <= ceiling);
    const groups = yield* Effect.all(
      selected.map((checker) =>
        checker.checks.pipe(
          Effect.catch((error): Effect.Effect<readonly RequirementCheck[]> => {
            const detail = error instanceof Error ? error.message : String(error);
            return Effect.succeed([
              {
                requirement: checker.requirement,
                plane: checker.plane,
                verdict: "skipped" as const,
                subject: { kind: "composition" as const, id: "composition" },
                detail: `checker crashed: ${detail}`,
              },
            ]);
          }),
        ),
      ),
    );
    const checks = groups.flat();
    const infraRed = checks.some(
      (check) => check.verdict === "skipped" && check.detail?.startsWith("checker crashed"),
    );
    const violated = checks.some((check) => check.verdict === "violated");
    return { coherent: !violated && !infraRed, checks };
  });

export const declareChecker = (
  requirement: string,
  plane: CheckPlane,
  checks: Effect.Effect<readonly RequirementCheck[], unknown>,
): CompositionChecker => ({ requirement, plane, checks });
