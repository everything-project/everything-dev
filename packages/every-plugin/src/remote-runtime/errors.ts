import { Data } from "effect";

export class NodeError extends Data.TaggedError("NodeError")<{
  readonly node: string;
  readonly specifier?: string;
  readonly cause: unknown;
}> {
  override get message() {
    const specifier = this.specifier ? ` while loading "${this.specifier}"` : "";
    return `node "${this.node}" failed${specifier}: ${describeCause(this.cause)}`;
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

export const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);
