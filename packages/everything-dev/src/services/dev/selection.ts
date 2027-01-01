import { Data, Effect } from "effect";
import type { ServiceDescriptor } from "./service-descriptor";

class DevSelectionError extends Data.TaggedError("DevSelectionError")<{
  message: string;
}> {}

const nameList = (value: string): string[] =>
  value
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);

interface SelectionInput {
  readonly only?: readonly string[] | undefined;
  readonly skip?: readonly string[] | undefined;
}

interface SelectionResult {
  /** The units that run, as their own map — the caller filters with this
   * instead of mutating the descriptor map it was handed. */
  readonly selected: ReadonlyMap<string, ServiceDescriptor>;
  readonly notices: readonly string[];
}

const namesOf = (values: readonly string[] | undefined): string[] =>
  (values ?? []).flatMap((value) => nameList(value));

/**
 * The unit-selection axes (#1585): `--only` names the units that run, `--skip`
 * removes units. Names may be map keys (`plugin:registry`) or owner names
 * (`registry` — the family: backend, ui companion, builders). The host is
 * never selectable-away — the composed app is the session's product; skipping
 * it is a loud notice, not a session without a server. A unit's derived
 * siblings ride with their owner: selecting a plugin selects its ui
 * companion, skipping a plugin skips its builders. `--skip` applies after
 * `--only`, so `--only plugin:x --skip ui` runs the plugin's backend without
 * its ui.
 */
export const resolveSelection = (
  services: ReadonlyMap<string, ServiceDescriptor>,
  input: SelectionInput,
): Effect.Effect<SelectionResult, DevSelectionError> =>
  Effect.gen(function* () {
    const only = namesOf(input.only);
    const skip = namesOf(input.skip);
    if (only.length === 0 && skip.length === 0) {
      return { selected: services, notices: [] };
    }

    const ownerNames = new Set<string>();
    for (const [key, descriptor] of services) {
      if (descriptor.owner && descriptor.owner !== key) ownerNames.add(descriptor.owner);
    }

    const expand = (names: readonly string[]): string[] | null => {
      const keys: string[] = [];
      const unknown: string[] = [];
      for (const name of names) {
        if (services.has(name)) {
          keys.push(name);
        } else if (ownerNames.has(name)) {
          for (const [key, descriptor] of services) {
            if (descriptor.owner === name) keys.push(key);
          }
        } else {
          unknown.push(name);
        }
      }
      return unknown.length > 0 ? null : keys;
    };

    const onlyKeys = expand(only);
    const skipKeys = expand(skip);
    if (onlyKeys === null || skipKeys === null) {
      const unknown = [...(onlyKeys === null ? only : []), ...(skipKeys === null ? skip : [])];
      return yield* new DevSelectionError({
        message: `unknown unit(s): ${unknown.join(", ")} — known units: ${[...services.keys()].join(", ")}`,
      });
    }

    const notices: string[] = [];
    if (skipKeys.includes("host")) {
      notices.push("host cannot be skipped — running it anyway");
    }
    const effectiveSkip = new Set(skipKeys.filter((name) => name !== "host"));

    const base = new Set<string>(["host"]);
    if (onlyKeys.length > 0) {
      for (const name of onlyKeys) {
        if (effectiveSkip.has(name)) continue;
        base.add(name);
        const descriptor = services.get(name);
        if (descriptor?.owner && descriptor.owner !== name) base.add(descriptor.owner);
      }
    } else {
      for (const key of services.keys()) base.add(key);
    }
    for (const name of effectiveSkip) {
      base.delete(name);
      const descriptor = services.get(name);
      if (descriptor?.owner && descriptor.owner !== name) base.delete(descriptor.owner);
    }

    if (onlyKeys.length > 0 && [...base].every((name) => name === "host")) {
      return yield* new DevSelectionError({
        message: "no units remain after --only/--skip — nothing to run",
      });
    }

    const selected = new Map<string, ServiceDescriptor>();
    for (const [key, descriptor] of services) {
      const owner = descriptor.owner;
      if (base.has(key) || (owner !== undefined && owner !== key && base.has(owner))) {
        selected.set(key, descriptor);
      }
    }

    return { selected, notices };
  });
