import { Context } from "effect";

/**
 * A published module's tag — a Context.Service whose runtime identity is its
 * registry coordinate (`publisher/name/Tag`). Effect service keys are
 * string-identified, so cross-publisher collision is structurally impossible,
 * and `tag.key` lets compose derive the coordinate from the imported tag.
 *
 * The generated `@registry/<publisher>__<name>` packages declare these, typed
 * from the published contract; consumers import them and hand them to
 * compose.
 */
export interface ModuleTag<Shape> extends Context.Key<ModuleTag<Shape>, Shape> {}

export const tagFor = <Shape>(tagId: string): ModuleTag<Shape> =>
  Context.Service<ModuleTag<Shape>, Shape>(tagId) as ModuleTag<Shape>;

export type ShapeOf<T> = T extends ModuleTag<infer S> ? S : never;
