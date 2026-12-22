import type { CoreSharedDepName } from "./mf-config";

export const loadEveryPluginSharedModule = () => import("../index");

export const coreModuleLoaders: Record<CoreSharedDepName, () => Promise<unknown>> = {
  // KEEP: the host-provided framework share loads on the same source graph as
  // the runtime. A package self-import can resolve the published entry when a
  // workspace script is launched through its package manager shim.
  "every-plugin": loadEveryPluginSharedModule,
  effect: () => import("effect"),
  zod: () => import("zod"),
  "@orpc/contract": () => import("@orpc/contract"),
  "@orpc/client": () => import("@orpc/client"),
  "@orpc/server": () => import("@orpc/server"),
};
