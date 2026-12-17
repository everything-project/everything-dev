/**
 * Release drift detection (#571, ADR 0078): release work derives from live
 * state, never git history. The release leg fires when `npmDrift` (a
 * workspace version is not on npm) or `pointerDrift` (the pointer trails);
 * the publish step also on tag or lock-asset drift (`publishDrift`). Unknown
 * states (npm, FastKV, or GitHub unreadable) never block: they read as
 * clean, matching the preflight npm gate's tolerance. The cross-check —
 * drifted on one side only, with a completed release cycle on record — is
 * drift and fails the publish pipeline loudly (#568's silent-skip class).
 */

import { compareSemver as compareVersions } from "../../utils/semver";

/** Tri-state pointer read: `present` (a completed release cycle exists),
 * `absent` (read succeeded, no remote — a first release), or `unknown` (the
 * read itself failed). */
export interface PointerRead {
  state: "absent" | "present" | "unknown";
  frameworkVersion?: string;
}

export interface ReleaseDeltaDetail {
  /** Publishable workspaces whose version npm does not serve yet. */
  unpublished: Array<{ name: string; version: string }>;
  localFrameworkVersion?: string;
  /** The published pointer's frameworkVersion — absent when no pointer exists. */
  pointerFrameworkVersion?: string;
  /** The pointer read succeeded and found a remote — a completed release cycle. */
  pointerExists: boolean;
}

export interface ReleaseDelta {
  npmDrift: boolean;
  pointerDrift: boolean;
  tagDrift: boolean;
  assetsDrift: boolean;
  publishDrift: boolean;
  /** The release leg — any drift. Drives release-conditional image tags. */
  release: boolean;
  detail: ReleaseDeltaDetail;
}

export type UnpublishedPackage = { name: string; version: string };

export interface ReleaseArtifactsRead {
  canonicalTag?: boolean;
  missingAssets?: string[];
}

/**
 * The pure decision core — no I/O. `pointer` is tri-state; `unpublished` is
 * optional (the npm step is not consulted everywhere: the deploy pipeline's
 * preflight npm gate already hard-fails unpublished versions before the
 * build, so in-pipeline the release classifier is the pointer alone).
 */
export function computeReleaseDelta(input: {
  pointer: PointerRead;
  localFrameworkVersion?: string;
  unpublished?: UnpublishedPackage[];
  releaseArtifacts?: ReleaseArtifactsRead;
}): ReleaseDelta {
  const unpublished = input.unpublished ?? [];
  const npmDrift = unpublished.length > 0;
  const { pointer, localFrameworkVersion, releaseArtifacts } = input;
  const pointerDrift =
    pointer.state === "unknown"
      ? false
      : pointer.state === "absent"
        ? Boolean(localFrameworkVersion)
        : Boolean(
            localFrameworkVersion &&
              pointer.frameworkVersion !== undefined &&
              compareVersions(pointer.frameworkVersion, localFrameworkVersion) < 0,
          );
  const tagDrift = releaseArtifacts?.canonicalTag === false;
  const assetsDrift = (releaseArtifacts?.missingAssets?.length ?? 0) > 0;
  return {
    npmDrift,
    pointerDrift,
    tagDrift,
    assetsDrift,
    publishDrift: npmDrift || tagDrift || assetsDrift,
    release: npmDrift || pointerDrift,
    detail: {
      unpublished,
      ...(localFrameworkVersion ? { localFrameworkVersion } : {}),
      ...(pointer.frameworkVersion ? { pointerFrameworkVersion: pointer.frameworkVersion } : {}),
      pointerExists: pointer.state === "present",
    },
  };
}
