import { Schema } from "effect";
import type {
  ApiInput,
  ApiRef,
  AppDescriptor,
  AppInput,
  AttachmentInput,
  PluginAttachmentRef,
  UiInput,
  UiRef,
} from "./schema";
import {
  ApiRefSchema,
  decodeAppDescriptor,
  PluginAttachmentRefSchema,
  UiRefSchema,
} from "./schema";

/**
 * The authored App — returns a pure, validated, serializable descriptor.
 * Constructors never execute app code (the descriptor IS the deployment plan);
 * resolution and deployment consume it as data.
 */
export function App(input: AppInput): AppDescriptor {
  return decodeAppDescriptor(input);
}

/** The app.api slot. */
export function API(input: ApiInput): ApiRef {
  return Schema.decodeUnknownSync(ApiRefSchema, { onExcessProperty: "error" })(input) as ApiRef;
}

/** The app.ui slot. */
export function UI(input: UiInput): UiRef {
  return Schema.decodeUnknownSync(UiRefSchema, { onExcessProperty: "error" })(input) as UiRef;
}

/**
 * Attach another App — by local workspace path (`Plugin("auth").path("plugins/auth")`)
 * or by published module reference (`Plugin("auth").extends("bos://…")`).
 * The attachment's `name` (the plugin's package name, e.g.
 * `@everything-dev/auth-plugin`) may differ from the registry key; pass it
 * through `extra` to override.
 */
export function Plugin<K extends string>(
  name: K,
): {
  path: (dir: string, extra?: Omit<PluginAttachmentRef, "path">) => PluginAttachmentRef;
  extends: (ref: string, extra?: Omit<PluginAttachmentRef, "extends">) => PluginAttachmentRef;
} {
  return {
    path: (dir, extra) =>
      Schema.decodeUnknownSync(PluginAttachmentRefSchema)({
        name,
        ...extra,
        path: dir,
      }) as PluginAttachmentRef,
    extends: (ref, extra) =>
      Schema.decodeUnknownSync(PluginAttachmentRefSchema)({
        name,
        ...extra,
        extends: ref,
      }) as PluginAttachmentRef,
  };
}
export { applyDevOverlay } from "./resolve";
