// verdict — the pure drift classifier (served/watch/client-event inputs → verdict)
export {
  type ClientEventCounts,
  type ConvergenceInputs,
  type ConvergenceVerdict,
  convergenceVerdict,
  type HostHealthSummary,
  hostHealthDegradedOf,
} from "./verdict";
// wire decode — the /.well-known/version payload → verdict constructor
export { convergenceVerdictFromVersion, healthWireOf } from "./version-wire";
