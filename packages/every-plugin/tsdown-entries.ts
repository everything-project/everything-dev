export interface EntrySpec {
  entry: string;
  export: string | null;
  require?: boolean;
}

export const entries: EntrySpec[] = [
  { entry: "src/index.ts", export: "." },
  { entry: "src/client.ts", export: "./client" },
  { entry: "src/logging.ts", export: "./logging" },
  { entry: "src/program.ts", export: "./program" },
  { entry: "src/contract-json.ts", export: "./contract-json" },
  { entry: "src/standalone/index.ts", export: "./standalone" },
  { entry: "src/identity.ts", export: "./identity" },
  { entry: "src/types.ts", export: "./types" },
  { entry: "src/errors.ts", export: "./errors" },
  { entry: "src/schema.ts", export: "./schema" },
  { entry: "src/remote-entry.ts", export: "./remote-entry" },
  { entry: "src/runtime/index.ts", export: "./runtime" },
  { entry: "src/runtime/mf-config.ts", export: null },
  { entry: "src/runtime/services/normalize.ts", export: "./normalize" },
  { entry: "src/shared-deps-spec.ts", export: "./shared-deps-spec" },
  { entry: "src/remote-runtime/index.ts", export: "./remote-runtime" },
  { entry: "src/build/rspack/index.ts", export: "./build/rspack" },
  { entry: "src/build/rspack/content.ts", export: "./build/rspack/content" },
  { entry: "src/build/artifact-names.ts", export: "./build/artifact-names" },
  { entry: "src/api-plugin-manifest.ts", export: "./api-plugin-manifest" },
  { entry: "src/version-manifest.ts", export: "./version-manifest" },
  { entry: "src/integrity.ts", export: "./integrity" },
  { entry: "src/ui/manifest/index.ts", export: "./ui/manifest" },
  { entry: "src/ui/manifest/generator.ts", export: "./ui/manifest-generator" },
  { entry: "src/ui/manifest/contract.ts", export: "./ui/manifest/contract" },
  { entry: "src/build/ui/index.ts", export: "./build/ui" },
  { entry: "src/dev/host.ts", export: "./dev-host" },
  { entry: "src/dev/serve.ts", export: "./dev-serve" },
  { entry: "src/dev/watch.ts", export: "./dev/watch" },
  { entry: "src/dev/generation.ts", export: "./dev-generation" },
  { entry: "src/cli.ts", export: null },
];
