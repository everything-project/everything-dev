export { type CompatRange, compatSatisfied } from "./compat";
export { type ComposeSpec, compose, type Placement, program, wire } from "./compose";
export {
  CompatRefused,
  type ComposeError,
  ConfigInvalid,
  ContractMismatch,
  RecordNotFound,
  RegistryUnavailable,
  RegistryUntrusted,
  WireInternal,
} from "./errors";
export { type ModuleTag, tagFor } from "./module-tag";
export {
  coordinateOf,
  httpRegistry,
  type ModuleCoordinate,
  type ModuleRecord,
  ModuleRecordSchema,
  parseModuleRef,
  pickVersion,
  type RegistryLedger,
  type RegistryPort,
  resolveRecord,
} from "./record";
export { nodeSpawn, type SpawnedHandle, type SpawnPort } from "./spawn";
