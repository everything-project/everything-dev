import { Context, Data } from "effect";

/**
 * The published module tag — a Context.Service whose runtime identity is its
 * registry coordinate (`publisher/name/Tag`). Two publishers' `Search` tags
 * can never collide: the coordinate IS the key string (Effect service keys are
 * string-identified).
 *
 * The generated `@registry/<publisher>__<name>` package declares one of these
 * per provided tag, typed from the published contract.
 */
export interface ModuleTag<Shape> extends Context.Key<ModuleTag<Shape>, Shape> {}

export const tagFor = <Shape>(tagId: string): ModuleTag<Shape> =>
  Context.Service<ModuleTag<Shape>, Shape>(tagId) as ModuleTag<Shape>;

export type ShapeOf<T> = T extends ModuleTag<infer S> ? S : never;

/**
 * The lockstep pin, as the consumer's process reports it. In production this
 * reads the consumer's own dependency manifest; the point is that compose
 * gates the record's `compat.effect` against the *installed* effect, loudly,
 * at compose time — never at first call.
 */
export const INSTALLED_EFFECT_VERSION = "4.1.4";
export const INSTALLED_ORPC_VERSION = "2.0.0-beta";

const majorOf = (version: string): number => {
  const match = /(\d+)/.exec(version);
  return match ? Number(match[1]) : Number.NaN;
};

export const compatSatisfied = (installed: string, range: string): boolean =>
  majorOf(installed) === majorOf(range);

export class CompatRefused extends Data.TaggedError("CompatRefused")<{
  readonly ref: string;
  readonly dependency: string;
  readonly installed: string;
  readonly required: string;
}> {}
