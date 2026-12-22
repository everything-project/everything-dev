import { describe, expect, it } from "vitest";
import { telemetryConfig } from "../../src/services/telemetry";

describe("telemetryConfig", () => {
  it("is off without an endpoint", () => {
    expect(telemetryConfig({})).toBeNull();
    expect(telemetryConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: "   " })).toBeNull();
  });

  it("derives the standard OTLP config from env", () => {
    const config = telemetryConfig({
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://api.axiom.co/v1/",
      OTEL_SERVICE_NAME: "host-prod",
      BOS_ACCOUNT: "acme.near",
      BOS_GATEWAY: "acme.example",
      BOS_HOSTING_SUBSTRATE: "fly",
      NODE_ENV: "production",
      OTEL_EXPORTER_OTLP_HEADERS: "x-unused=1",
    });
    expect(config).toEqual({
      baseUrl: "https://api.axiom.co/v1",
      resource: {
        serviceName: "host-prod",
        attributes: {
          "bos.account": "acme.near",
          "bos.gateway": "acme.example",
          "bos.substrate": "fly",
          "deployment.env": "production",
        },
      },
    });
  });

  it("defaults the service name and drops empty attributes", () => {
    const config = telemetryConfig({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
      BOS_ACCOUNT: "  ",
      NODE_ENV: "",
    });
    expect(config?.resource.serviceName).toBe("everything-host");
    expect(config?.resource.attributes).toEqual({});
  });
});
