import { Context, Effect, Layer } from "effect";
import { IntegritySpine } from "every-plugin/remote-runtime";
import { FederationContainers } from "./containers";
import { FederationLoader } from "./loader";
import { makeSsrSpine } from "./shared";

/**
 * The federation seam's umbrella: one layer for the host's server wiring and
 * one tag the server effect yields to tie the services to its scope. The
 * per-service finalizers (composition instance teardown, scoped container
 * servers) run when the owning scope closes — there is no global disposal.
 * The spine is self-provided (the production default, makeSsrSpine()); tests
 * inject a fake through layerWith({ spine }).
 */
export class FederationLifecycle extends Context.Service<FederationLifecycle, undefined>()(
  "host/FederationLifecycle",
) {
  static readonly layerWith = (deps?: { readonly spine?: IntegritySpine["Service"] }) =>
    Layer.mergeAll(
      FederationLoader.layer,
      FederationContainers.layer,
      Layer.effect(FederationLifecycle, Effect.succeed(FederationLifecycle.of(undefined))),
    ).pipe(Layer.provide(Layer.succeed(IntegritySpine, deps?.spine ?? makeSsrSpine())));

  static readonly layer = FederationLifecycle.layerWith();
}
