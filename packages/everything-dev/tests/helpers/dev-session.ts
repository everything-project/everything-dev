import { Effect, Layer } from "effect";
import { ShellEnvLive } from "../../src/env/project-env";
import { SupervisorLive } from "../../src/services/boot/adapters";
import type { Supervisor } from "../../src/services/boot/units";
import { DevRenderer, type DevRendererHandle } from "../../src/services/dev/render";
import {
  type AppOrchestrator,
  DevGeneratedEnvLive,
  DevRuntimeConfigLive,
  type ServiceDescriptor,
  ServiceDescriptorMapLive,
} from "../../src/services/dev/service-descriptor";
import {
  type DevSessionDeps,
  type DevSessionHandle,
  runDevSession,
} from "../../src/services/dev/session";
import { NodeIoLayer } from "../../src/services/platform/node-io";
import type { RuntimeConfig } from "../../src/types";

/** Everything a `runDevSession` needs from its environment, as one object.
 * The session reads six services; a spec states only what differs from the
 * default composition, and never assembles the layer stack itself. */
export interface DevSessionSetup {
  configDir: string;
  orchestrator: AppOrchestrator;
  descriptors: readonly ServiceDescriptor[] | ReadonlyMap<string, ServiceDescriptor>;
  runtimeConfig: RuntimeConfig;
  /** The view the display tail renders into; defaults to a no-op. */
  view?: DevRendererHandle;
  /** Session seams. The readiness deadline defaults to a unit-test scale —
   * real HTTP probes against nothing would otherwise burn the full window. */
  deps?: DevSessionDeps;
  /** Replaces the real supervisor, for specs that script the units. */
  supervisor?: Layer.Layer<Supervisor>;
}

const noopView = (): DevRendererHandle => ({
  updateProcess: () => {},
  addLog: () => {},
  exportSummary: () => {},
  unmount: () => {},
});

export const devSessionLayer = (setup: DevSessionSetup) =>
  Layer.mergeAll(
    NodeIoLayer,
    ServiceDescriptorMapLive(
      new Map(
        Array.isArray(setup.descriptors)
          ? setup.descriptors.map((descriptor) => [descriptor.key, descriptor])
          : [...setup.descriptors],
      ),
    ),
    DevRuntimeConfigLive(setup.runtimeConfig),
    DevGeneratedEnvLive({}),
    ShellEnvLive({}),
    Layer.succeed(DevRenderer, DevRenderer.of({ create: () => setup.view ?? noopView() })),
    setup.supervisor ??
      SupervisorLive({
        generatedEnv: {},
        shellTier: {},
        runtimeConfig: setup.runtimeConfig,
      }),
  );

/** A session bound to its environment but not yet run — for a spec that
 * forks it inside its own `Effect.gen` and drives it. The error channel is
 * `runDevSession`'s own, so a spec can `catchTag` a boot failure. */
export const devSessionEffect = (
  setup: DevSessionSetup,
  onHandle: (handle: DevSessionHandle) => void = () => {},
) =>
  Effect.scoped(
    runDevSession(setup.configDir, setup.orchestrator, onHandle, {
      readinessDeadlineMs: 500,
      ...setup.deps,
    }),
  ).pipe(Effect.provide(devSessionLayer(setup)));

/** Starts the session in the background and hands back the ways to reach it. */
export const startDevSession = (setup: DevSessionSetup) => {
  let handle: DevSessionHandle | null = null;
  const program = devSessionEffect(setup, (next) => {
    handle = next;
  });
  return {
    program,
    handle: (): DevSessionHandle => {
      if (!handle) throw new Error("session handle never became ready");
      return handle;
    },
    done: Effect.runPromiseExit(program),
  };
};

/** A view that records what the display tail would have shown. */
export interface ShownLine {
  source: string;
  line: string;
  isError: boolean;
}

export const recordingView = () => {
  const lines: ShownLine[] = [];
  const view: DevRendererHandle = {
    ...noopView(),
    addLog: (source, line, isError = false) => {
      lines.push({ source, line, isError });
    },
  };
  return { view, lines };
};
