import { NodeHttpClient } from "@effect/platform-node";
import { Layer } from "effect";
import { Otlp, type OtlpExporter, OtlpSerialization } from "effect/observability";

export interface TelemetryConfig {
  readonly baseUrl: string;
  readonly resource: {
    readonly serviceName: string;
    readonly attributes: Record<string, string>;
  };
}

const RESOURCE_ENV: ReadonlyArray<readonly [string, string]> = [
  ["bos.account", "BOS_ACCOUNT"],
  ["bos.gateway", "BOS_GATEWAY"],
  ["bos.substrate", "BOS_HOSTING_SUBSTRATE"],
  ["deployment.env", "NODE_ENV"],
];

export function telemetryConfig(env: Record<string, string | undefined>): TelemetryConfig | null {
  const baseUrl = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim().replace(/\/+$/, "");
  if (!baseUrl) return null;
  const attributes: Record<string, string> = {};
  for (const [key, name] of RESOURCE_ENV) {
    const value = env[name]?.trim();
    if (value) attributes[key] = value;
  }
  return {
    baseUrl,
    resource: {
      serviceName: env.OTEL_SERVICE_NAME?.trim() || "everything-host",
      attributes,
    },
  };
}

export function telemetryLayer(config: TelemetryConfig): Layer.Layer<OtlpExporter.Flusher> {
  return Otlp.layerJson({
    baseUrl: config.baseUrl,
    resource: {
      serviceName: config.resource.serviceName,
      attributes: config.resource.attributes,
    },
  }).pipe(Layer.provide(OtlpSerialization.layerJson), Layer.provide(NodeHttpClient.layerUndici));
}
