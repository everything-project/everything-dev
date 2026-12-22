import { Context, Data, Effect, Layer } from "effect";
import type { RegistryModuleDetail, RegistryModuleSummary } from "../contract";

export class ModuleNotFound extends Data.TaggedError("ModuleNotFound")<{
  readonly publisher: string;
  readonly name: string;
}> {}

export class ModuleCatalog extends Context.Service<
  ModuleCatalog,
  {
    readonly list: Effect.Effect<readonly RegistryModuleSummary[]>;
    readonly detail: (
      publisher: string,
      name: string,
    ) => Effect.Effect<RegistryModuleDetail, ModuleNotFound>;
  }
>()("registry/ModuleCatalog") {}

const toSummary = ({
  contractHash: _contractHash,
  versions: _versions,
  procedures: _procedures,
  requires: _requires,
  composeSnippet: _composeSnippet,
  ...summary
}: RegistryModuleDetail): RegistryModuleSummary => summary;

export const ModuleCatalogLive = (
  catalog: readonly RegistryModuleDetail[],
): Layer.Layer<ModuleCatalog> =>
  Layer.succeed(ModuleCatalog, {
    list: Effect.succeed(catalog.map(toSummary)),
    detail: Effect.fn("ModuleCatalog.detail")(function* (publisher: string, name: string) {
      const found = catalog.find(
        (moduleDetail) => moduleDetail.publisher === publisher && moduleDetail.name === name,
      );
      if (!found) {
        return yield* new ModuleNotFound({ publisher, name });
      }
      return found;
    }),
  });
