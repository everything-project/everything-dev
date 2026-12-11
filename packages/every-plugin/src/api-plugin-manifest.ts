import { z } from "zod";

export const API_PLUGIN_MANIFEST_FILE = "plugin.manifest.json";

const TypesArtifactSchema = z.object({
  path: z.string().min(1),
  sha256: z.string().optional(),
});

export const ApiPluginManifestSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal("every-plugin/manifest"),
  plugin: z.object({ name: z.string(), version: z.string() }),
  runtime: z.object({ remoteEntry: z.string() }),
  contract: z
    .object({
      kind: z.literal("orpc"),
      types: TypesArtifactSchema.extend({ exportName: z.string(), typeName: z.string() }),
    })
    .optional(),
  additionalExports: z
    .array(TypesArtifactSchema.extend({ exports: z.array(z.string()) }))
    .optional(),
  content: z.object({ compiler: z.string() }).optional(),
  docs: z.object({ dir: z.string() }).optional(),
  secrets: z.array(z.string()).optional(),
  plugins: z
    .array(
      z.object({
        key: z.string(),
        name: z.string(),
        url: z.string(),
        requires: z.array(z.string()).optional(),
        secrets: z.array(z.string()).optional(),
        variables: z.record(z.string(), z.json()).optional(),
      }),
    )
    .optional(),
  requires: z.array(z.string()).optional(),
});

export type ApiPluginManifest = z.infer<typeof ApiPluginManifestSchema>;
