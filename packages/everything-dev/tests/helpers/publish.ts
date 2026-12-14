import { Effect, Layer } from "effect";
import { SignerService } from "../../src/services/auth/signer";
import { BundleStorage, PreflightService, RegistryStore } from "../../src/services/deploy/deps";
import type { PreflightDeps } from "../../src/services/deploy/preflight";
import { type DeployTrainRender, DeployTrainRenderService } from "../../src/services/deploy/render";
import {
  type DeployTrainInput,
  PublishService,
  type PublishToFastKvResult,
} from "../../src/services/deploy/train";
import type { StorageLegDeps } from "../../src/services/deploy/upload-leg";

export const runPublish = (
  input: DeployTrainInput,
  preflight: PreflightDeps = { checkPublishKeyHealth: async () => ({ ok: true }) },
  overrides?: { storage?: StorageLegDeps; render?: DeployTrainRender },
): Promise<PublishToFastKvResult> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const publish = yield* PublishService;
      return yield* publish.publish(input);
    }).pipe(
      Effect.catchTag("PublishError", (error) => Effect.succeed(error.toResult())),
      Effect.provide(
        PublishService.Live.pipe(
          Layer.provide(
            Layer.mergeAll(
              overrides?.storage
                ? Layer.succeed(BundleStorage, BundleStorage.of(overrides.storage))
                : BundleStorage.Live,
              RegistryStore.Live,
              SignerService.Live,
              Layer.succeed(PreflightService, PreflightService.of(preflight)),
              ...(overrides?.render
                ? [
                    Layer.succeed(
                      DeployTrainRenderService,
                      DeployTrainRenderService.of(overrides.render),
                    ),
                  ]
                : []),
            ),
          ),
        ),
      ),
    ),
  );
