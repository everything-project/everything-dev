import { describe, expect, it } from "vitest";
import { destroyConfirmationAction, stageFailureOf } from "../../src/handlers/stage";
import {
  DeployFailed,
  HealthTimeout,
  HostingOperationFailed,
  InstanceNotFound,
} from "../../src/services/hosting/adapter";

describe("destroyConfirmationAction", () => {
  it("--yes proceeds on any surface", () => {
    expect(destroyConfirmationAction(true, true)).toBe("proceed");
    expect(destroyConfirmationAction(true, false)).toBe("proceed");
  });

  it("a TTY confirms interactively", () => {
    expect(destroyConfirmationAction(false, true)).toBe("confirm");
  });

  it("a non-TTY refuses — destroy is never the default for agents and CI", () => {
    expect(destroyConfirmationAction(false, false)).toBe("refuse");
  });
});

describe("stageFailureOf — the _tag → kind mapping", () => {
  it("a HealthTimeout names the kind, the last probe, and both follow-ups", () => {
    const failure = stageFailureOf(
      new HealthTimeout({
        stage: "preview",
        url: "https://bos-preview-abc123.fly.dev/health",
        attempts: 24,
        lastError: "status degraded",
      }),
    );
    expect(failure.kind).toBe("health-timeout");
    expect(failure.hint).toContain("status degraded");
    expect(failure.hint).toContain("bos stage status");
    expect(failure.hint).toContain("bos stage destroy");
  });

  it("a HealthTimeout without a captured probe still names the reclaim path", () => {
    const failure = stageFailureOf(
      new HealthTimeout({ stage: "preview", url: "https://x.fly.dev/health", attempts: 12 }),
    );
    expect(failure.kind).toBe("health-timeout");
    expect(failure.hint).not.toContain("last probe");
    expect(failure.hint).toContain("bos stage destroy");
  });

  it("a HealthTimeout with a non-started boot state classifies as boot-failed and points at the publish + logs (#1970)", () => {
    const failure = stageFailureOf(
      new HealthTimeout({
        stage: "preview",
        url: "https://bos-preview-abc123.fly.dev/health",
        attempts: 24,
        bootState: "exited",
      }),
    );
    expect(failure.kind).toBe("boot-failed");
    expect(failure.hint).toContain("never reached running");
    expect(failure.hint).toContain("bos publish");
    expect(failure.hint).toContain("flyctl logs -a bos-preview-abc123");
  });

  it("a bootState of started stays health-timeout — the machine is up, the probe is failing", () => {
    const failure = stageFailureOf(
      new HealthTimeout({
        stage: "preview",
        url: "https://x.fly.dev/health",
        attempts: 12,
        bootState: "started",
      }),
    );
    expect(failure.kind).toBe("health-timeout");
    expect(failure.hint).toContain("bos stage status");
  });

  it("a DeployFailed warns that the attempt leaked billable resources", () => {
    const failure = stageFailureOf(
      new DeployFailed({ stage: "preview", reason: "machine create failed" }),
    );
    expect(failure.kind).toBe("deploy-failed");
    expect(failure.hint).toContain("bos stage destroy");
  });

  it("a HostingOperationFailed names the kind without inventing a hint", () => {
    const failure = stageFailureOf(
      new HostingOperationFailed({
        stage: "preview",
        operation: "stop",
        reason: "machines list unreachable",
      }),
    );
    expect(failure.kind).toBe("hosting-error");
    expect(failure.hint).toBeUndefined();
  });

  it("an InstanceNotFound points at the deploy that creates one", () => {
    const failure = stageFailureOf(new InstanceNotFound({ stage: "ghost" }));
    expect(failure.kind).toBe("instance-not-found");
    expect(failure.hint).toContain("bos stage deploy");
  });

  it("an untagged error carries no kind", () => {
    const failure = stageFailureOf(new Error("substrate unavailable"));
    expect(failure.kind).toBeUndefined();
    expect(failure.hint).toBeUndefined();
    expect(failure.error).toBe("substrate unavailable");
  });
});
