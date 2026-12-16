import { Context, Data, Effect, Layer } from "effect";
import type { ORPCError } from "@orpc/server";
import { type Effectify } from "../../bridge";
import type { contract as vaultContract } from "../vault/contract";

/**
 * THE REQUIRED SIBLING — declared as a requirement, typed straight from the
 * sibling's CONTRACT. No adapter, no buildLayer: the unit yields this tag,
 * the runtime owner provides it, and the carrier is nobody's business here.
 */
export class Vault extends Context.Service<Vault, Effectify<typeof vaultContract>>()(
  "proto/orchestrator/Vault",
) {}

export class DeployBlocked extends Data.TaggedError("DeployBlocked")<{
  readonly stage: string;
  readonly message: string;
}> {}

interface DeploymentRecord {
  readonly deploymentId: string;
  readonly stage: string;
  readonly at: number;
}

export class Orchestrator extends Context.Service<
  Orchestrator,
  {
    deploy(
      stage: string,
    ): Effect.Effect<
      { deploymentId: string; stage: string; tokenKey: string; viaCarrier: string },
      DeployBlocked
    >;
    status(): Effect.Effect<{ deployments: DeploymentRecord[] }>;
  }
>()("proto/orchestrator/Orchestrator") {}

/**
 * The unit's layer, with its requirement EXPOSED — R = Vault. That exposure is
 * the declaration; there is nothing else to write. The runtime owner provides
 * the sibling from the descriptor (`Layer.provide`), so flipping the vault
 * between carriers changes nothing here.
 *
 * `requires` is the one declarative line the supervisor reads to know which
 * sibling tags to satisfy.
 */
export const requires = { vault: Vault } as const;

export const Live = Layer.effect(
  Orchestrator,
  Effect.gen(function* () {
    const vault = yield* Vault;
    const deployments: DeploymentRecord[] = [];

    return Orchestrator.of({
      deploy: (stage) =>
        Effect.gen(function* () {
          // the required-sibling call — typed errors across the carrier:
          // SECRET_NOT_FOUND arrives as an ORPCError over BOTH carriers and is
          // mapped to a domain failure here, exactly once
          const token = yield* vault.getSecret({ key: "deploy-token" }).pipe(
            Effect.catch((error: ORPCError<string, unknown>) =>
              Effect.fail(
                new DeployBlocked({
                  stage,
                  message:
                    error.code === "SECRET_NOT_FOUND"
                      ? "vault has no deploy-token secret"
                      : `vault unreachable: ${String(error.message ?? error)}`,
                }),
              ),
            ),
          );

          const record: DeploymentRecord = {
            deploymentId: `dep_${Math.random().toString(16).slice(2, 10)}`,
            stage,
            at: Date.now(),
          };
          deployments.unshift(record);
          return {
            deploymentId: record.deploymentId,
            stage: record.stage,
            tokenKey: token.key,
            viaCarrier: "recorded-by-supervisor",
          };
        }),
      status: () => Effect.succeed({ deployments: [...deployments] }),
    });
  }),
);
