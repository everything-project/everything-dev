import { ORPCError } from "@orpc/server";
import { createPluginRuntime } from "every-plugin/runtime";
import { describe, expect, it } from "vitest";
import { classifyPluginFailure, PluginRuntimeError } from "../../src/runtime/errors";
import { TEST_REGISTRY } from "../registry";

const SECRETS_CONFIG = {
  API_KEY: "test-api-key-value",
};

describe("Error Handling Integration Tests", () => {
  describe("Initialization Errors", () => {
    it("should handle invalid API key during initialization", async () => {
      const runtime = createPluginRuntime({
        registry: TEST_REGISTRY,
        secrets: SECRETS_CONFIG,
      });

      try {
        await runtime.usePlugin("test-plugin", {
          variables: { baseUrl: "http://localhost:1337" },
          secrets: { apiKey: "invalid-key" },
        });
        expect.fail("Should have thrown PluginRuntimeError");
      } catch (error: any) {
        expect(error).toBeInstanceOf(PluginRuntimeError);
        expect(error.pluginId).toBe("test-plugin");
        expect(error.operation).toBe("initialize-plugin");
        expect(classifyPluginFailure(error).kind).toBe("unknown");
        expect(classifyPluginFailure(error).retryable).toBe(false);
        expect(error.cause).toBeDefined();
        expect(error.cause.message).toContain("Invalid API key");
      }
    }, 10000);

    it("should handle connection failures during initialization", async () => {
      const runtime = createPluginRuntime({
        registry: TEST_REGISTRY,
        secrets: SECRETS_CONFIG,
      });

      try {
        await runtime.usePlugin("test-plugin", {
          variables: { baseUrl: "http://localhost:1337" },
          secrets: { apiKey: "connection-fail" },
        });
        expect.fail("Should have thrown PluginRuntimeError");
      } catch (error: any) {
        expect(error).toBeInstanceOf(PluginRuntimeError);
        expect(error.pluginId).toBe("test-plugin");
        expect(error.operation).toBe("initialize-plugin");
        expect(classifyPluginFailure(error).retryable).toBe(false);
        expect(error.cause).toBeDefined();
        expect(error.cause.message).toContain("Failed to connect");
      }
    }, 10000);

    it("should handle missing required config", async () => {
      const runtime = createPluginRuntime({
        registry: TEST_REGISTRY,
        secrets: SECRETS_CONFIG,
      });

      try {
        await runtime.usePlugin("test-plugin", {
          variables: { baseUrl: "http://localhost:1337" },
          // @ts-expect-error - Testing missing required field
          secrets: {},
        });
        expect.fail("Should have thrown PluginRuntimeError");
      } catch (error: any) {
        expect(error).toBeInstanceOf(PluginRuntimeError);
        expect(error.pluginId).toBe("test-plugin");
        expect(error.operation).toBe("validate-secrets");
        expect(classifyPluginFailure(error).retryable).toBe(false);
      }
    }, 10000);

    it("should handle invalid plugin ID", async () => {
      const runtime = createPluginRuntime({
        registry: TEST_REGISTRY,
        secrets: SECRETS_CONFIG,
      });

      try {
        // @ts-expect-error - Testing invalid plugin ID
        await runtime.usePlugin("non-existent-plugin", {
          variables: { baseUrl: "http://localhost:1337" },
          secrets: { apiKey: "test-key" },
        });
        expect.fail("Should have thrown PluginRuntimeError");
      } catch (error: any) {
        expect(error).toBeInstanceOf(PluginRuntimeError);
        expect(error.pluginId).toBe("non-existent-plugin");
        expect(error.operation).toBe("validate-plugin-id");
        expect(classifyPluginFailure(error).retryable).toBe(false);
        expect(error.cause.message).toContain("not found in registry");
      }
    }, 10000);
  });

  describe("oRPC Errors", () => {
    it("propagates oRPC errors across the wire — code, data, and message pass through", async () => {
      const runtime = createPluginRuntime({
        registry: TEST_REGISTRY,
        secrets: SECRETS_CONFIG,
      });

      const { createClient } = await runtime.usePlugin("test-plugin", {
        variables: { baseUrl: "http://localhost:1337", timeout: 5000 },
        secrets: { apiKey: "test-api-key-value" },
      });

      const client = createClient();

      for (const errorType of ["UNAUTHORIZED", "RATE_LIMITED", "FORBIDDEN"] as const) {
        try {
          await client.throwError({ errorType });
          expect.fail("Should have thrown ORPCError");
        } catch (error: any) {
          expect(error).toBeInstanceOf(ORPCError);
          expect(error.code).toBe(errorType);
          expect(error.data).toBeDefined();
        }
      }

      const customMessage = "Custom error message for testing";
      try {
        await client.throwError({ errorType: "UNAUTHORIZED", customMessage });
        expect.fail("Should have thrown ORPCError");
      } catch (error: any) {
        expect(error).toBeInstanceOf(ORPCError);
        expect(error.code).toBe("UNAUTHORIZED");
        expect(error.message).toBe(customMessage);
      }
    }, 10000);
  });
});
