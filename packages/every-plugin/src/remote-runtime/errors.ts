import { Data } from "effect";

export class NodeError extends Data.TaggedError("NodeError")<{
  readonly node: string;
  readonly specifier?: string;
  readonly cause: unknown;
}> {
  override get message() {
    const specifier = this.specifier ? ` while loading "${this.specifier}"` : "";
    return `node "${this.node}" failed${specifier}: ${describeNodeError(this.cause)}`;
  }
}

export class SharedProvisionError extends Data.TaggedError("SharedProvisionError")<{
  readonly plane: "core" | "ui" | "process" | "app";
  readonly dep: string;
  readonly detail: string;
}> {
  override get message() {
    return `shared provision failed for "${this.dep}" on the ${this.plane} plane: ${this.detail}`;
  }
}

export class HostSharedUnresolvable extends Data.TaggedError("HostSharedUnresolvable")<{
  readonly dep: string;
  readonly detail: string;
}> {
  override get message() {
    return (
      `"${this.dep}" is declared provided but does not resolve from the host process ` +
      `(${this.detail}). Install it in the providing workspace or check nodeLinker: hoisted.`
    );
  }
}

export type RemoteReconcileTag = "pin-conflict" | "loaded-under-other-pin" | "identity-skew";

/**
 * The registration-time reconciliation failures (plan 124's taxonomy): a
 * remote that cannot join this process under the requested pin refuses with
 * a named tag — `pin-conflict` (another live runtime holds a different pin),
 * `loaded-under-other-pin` (this process already runs the remote's bytes
 * under a different pin), `identity-skew` (the remote's embedded
 * Effect-critical singleton versions disagree with this runtime's). The
 * message carries the repair; the tag is the machine-readable discriminator.
 */
export class RemoteReconcileError extends Data.TaggedError("RemoteReconcileError")<{
  readonly tag: RemoteReconcileTag;
  readonly detail: string;
}> {
  override get message() {
    return this.detail;
  }
}

export type VerifiedBytesTag = "integrity-mismatch" | "origin-unreachable";

/**
 * The verified-fetch pipeline's failures (plan 124's taxonomy, the load/hook
 * layer): `integrity-mismatch` — the origin's bytes do not satisfy the URL's
 * pin (the CDN copy changed; the config pin is the contract — republish or
 * investigate); `origin-unreachable` — the pinned URL could not be fetched
 * (CDN/registry outage; the next load re-probes). A verification failure
 * THROWS — it must never become a Response body, because MF would evaluate
 * it as script and surface a syntax error instead of the cause.
 */
export class VerifiedBytesError extends Data.TaggedError("VerifiedBytesError")<{
  readonly tag: VerifiedBytesTag;
  readonly url: string;
  readonly detail: string;
  readonly cause?: unknown;
}> {
  override get message() {
    return this.tag === "integrity-mismatch"
      ? `${this.url} does not match its pin (${this.detail}) — the CDN copy changed; the config pin is the contract, republish or investigate`
      : `origin unreachable for pinned URL ${this.url} (${this.detail}) — CDN/registry outage; the next load re-probes`;
  }
}

/** One renderer for the node error family: a tagged member renders with its
 * declared remedy; anything else renders as its cause string. */
export const describeNodeError = (error: unknown): string => {
  if (
    error instanceof VerifiedBytesError ||
    error instanceof NodeError ||
    error instanceof SharedProvisionError ||
    error instanceof HostSharedUnresolvable ||
    error instanceof RemoteReconcileError
  ) {
    return error.message;
  }
  return describeCause(error);
};

export const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

/** The shared-provision catch shape: a caller's failure passes through when
 * it is already the tagged error, otherwise it wraps with the plane that was
 * provisioning. */
export const wrapSharedProvisionCause =
  (plane: SharedProvisionError["plane"]) =>
  (cause: unknown): SharedProvisionError =>
    cause instanceof SharedProvisionError
      ? cause
      : new SharedProvisionError({
          plane,
          dep: "shared map",
          detail: describeCause(cause),
        });
