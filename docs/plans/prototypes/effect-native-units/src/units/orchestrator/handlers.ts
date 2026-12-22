import { Effect } from "effect";
import { implement } from "@orpc/server";
import "@orpc/experimental-effect/extensions/effect";
import type { WithEffectContext } from "@orpc/experimental-effect";
import { featureScoped } from "../../bridge";
import type { UnitContext } from "../../context";
import { contract } from "./contract";
import { DeployBlocked, Orchestrator } from "./service";

type OrchestratorContext = UnitContext<unknown> & WithEffectContext<unknown>;

const builder = implement(contract).$context<OrchestratorContext>();

export const router = {
  ping: builder.ping.effect(function* () {
    return {
      ok: true as const,
      unit: "orchestrator" as const,
      timestamp: Date.now(),
    };
  }),

  deploy: builder.deploy.effect(function* ({ input, context, errors }) {
    const orchestrator = yield* Orchestrator;
    const started = Date.now();
    const result = yield* featureScoped(context.feature)(orchestrator.deploy(input.stage)).pipe(
      Effect.catchTag("DeployBlocked", (e) =>
        Effect.fail(errors.DEPLOY_BLOCKED({ message: e.message })),
      ),
    );
    context.usage.record({
      unit: "orchestrator",
      feature: context.feature,
      procedure: "deploy",
      ms: Date.now() - started,
      ts: started,
    });
    context.log(`deployed ${result.deploymentId} to ${result.stage}`);
    return result;
  }),

  status: builder.status.effect(function* () {
    const orchestrator = yield* Orchestrator;
    return yield* orchestrator.status();
  }),
};
