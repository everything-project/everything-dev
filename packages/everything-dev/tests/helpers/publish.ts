import { Effect, Layer } from "effect";
import { SignerService } from "../../src/services/auth/signer";
import { BundleStorage, PreflightService, RegistryStore } from "../../src/services/deploy/deps";
import type { PreflightDeps } from "../../src/services/deploy/preflight";
import {
  type PublishInput,
  type PublishOutcome,
  PublishService,
} from "../../src/services/deploy/publish/pipeline";
import { type DeployRender, DeployRenderService } from "../../src/services/deploy/render";
import type { StorageDeps } from "../../src/services/deploy/upload";

export const runPublish = (
  input: PublishInput,
  preflight: PreflightDeps = { checkPublishKeyHealth: async () => ({ ok: true }) },
  overrides?: { storage?: StorageDeps; render?: DeployRender },
): Promise<PublishOutcome> =>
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
                ? [Layer.succeed(DeployRenderService, DeployRenderService.of(overrides.render))]
                : []),
            ),
          ),
        ),
      ),
    ),
  );
