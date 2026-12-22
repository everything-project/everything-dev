import { Data } from "effect";

export class RecordNotFound extends Data.TaggedError("RecordNotFound")<{
  readonly ref: string;
}> {}

export class RegistryUnavailable extends Data.TaggedError("RegistryUnavailable")<{
  readonly registry: string;
  readonly cause: unknown;
}> {}

export class RegistryUntrusted extends Data.TaggedError("RegistryUntrusted")<{
  readonly ref: string;
  readonly reason: string;
}> {}

export class CompatRefused extends Data.TaggedError("CompatRefused")<{
  readonly ref: string;
  readonly dependency: string;
  readonly supported: string;
  readonly required: string;
}> {}

export class ContractMismatch extends Data.TaggedError("ContractMismatch")<{
  readonly url: string;
  readonly expected: string;
  readonly served: string;
}> {}

export class WireInternal extends Data.TaggedError("WireInternal")<{
  readonly cause: unknown;
}> {}

export class ConfigInvalid extends Data.TaggedError("ConfigInvalid")<{
  readonly reason: string;
}> {}

export type ComposeError =
  | RecordNotFound
  | RegistryUnavailable
  | RegistryUntrusted
  | CompatRefused
  | ContractMismatch
  | WireInternal
  | ConfigInvalid;
