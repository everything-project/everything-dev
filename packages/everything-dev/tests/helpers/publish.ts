import { Effect, Layer } from "effect";
import { SignerService } from "../../src/services/auth/signer";
import { BundleStorage, PreflightService, RegistryStore } from "../../src/services/deploy/deps";
import type { PreflightDeps } from "../../src/services/deploy/preflight";
import {
  type DeployTrainInput,
  PublishService,
  type PublishToFastKvResult,
} from "../../src/services/deploy/train";

export const runPublish = (
  input: DeployTrainInput,
  preflight: PreflightDeps = { checkPublishKeyHealth: async () => ({ ok: true }) },
): Promise<PublishToFastKvResult> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const publish = yield* PublishService;
      return yield* publish.publish(input);
    }).pipe(
      Effect.catchTag("PublishTrainError", (error) => Effect.succeed(error.toResult())),
      Effect.provide(
        PublishService.Live.pipe(
          Layer.provide(
            Layer.mergeAll(
              BundleStorage.Live,
              RegistryStore.Live,
              SignerService.Live,
              Layer.succeed(PreflightService, PreflightService.of(preflight)),
            ),
          ),
        ),
      ),
    ),
  );
