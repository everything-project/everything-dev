export interface PublishablePackage {
  name: string;
  version: string;
}

export declare function publishablePackages(rootDir: string): PublishablePackage[];

export declare function probeNpmPublished(
  pkg: PublishablePackage,
  fetchImpl: typeof fetch,
): Promise<boolean | null>;

export interface ReleaseArtifactsProbe {
  canonicalTag?: boolean;
  missingAssets?: string[];
}

export declare function probeReleaseArtifacts(
  repository: string,
  version: string,
  fetchImpl: typeof fetch,
  token?: string,
): Promise<ReleaseArtifactsProbe | undefined>;

export interface GatheredReleaseDelta {
  delta: {
    npmDrift: boolean;
    pointerDrift: boolean;
    tagDrift: boolean;
    assetsDrift: boolean;
    publishDrift: boolean;
    release: boolean;
    detail: {
      unpublished: PublishablePackage[];
      localFrameworkVersion?: string;
      pointerFrameworkVersion?: string;
      pointerExists: boolean;
    };
  };
  localVersion?: string;
  pointerRead: {
    state: "absent" | "present" | "unknown";
    frameworkVersion?: string;
  };
}

export interface GatherReleaseDeltaInput {
  configDir: string;
  account?: string;
  gateway?: string;
  registry?: string;
  fetchImpl?: typeof fetch;
  releaseArtifacts?: ReleaseArtifactsProbe;
}

export declare function gatherReleaseDelta(
  input: GatherReleaseDeltaInput,
): Promise<GatheredReleaseDelta>;
