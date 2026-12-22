import { Context } from "effect";

export interface ModuleTag<Shape> extends Context.Key<ModuleTag<Shape>, Shape> {}

export const tagFor = <Shape>(tagId: string): ModuleTag<Shape> =>
  Context.Service<ModuleTag<Shape>, Shape>(tagId) as ModuleTag<Shape>;

export type ShapeOf<T> = T extends ModuleTag<infer S> ? S : never;
