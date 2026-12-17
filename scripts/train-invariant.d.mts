export declare function fastkvLatestUrl(account: string, gateway: string, keyPath: string): string;

export declare function distTagFor(version: string): string;

export interface InvariantLegResult {
  ok: boolean;
  detail: string;
  digest?: string;
}

export declare function npmLeg(
  fetchImpl: typeof fetch,
  npmPackage: string,
  version: string,
  distTag?: string,
): Promise<InvariantLegResult>;

export declare function pointerLeg(
  fetchImpl: typeof fetch,
  account: string,
  gateway: string,
  version: string,
): Promise<InvariantLegResult>;

export declare function slotLeg(
  fetchImpl: typeof fetch,
  account: string,
  gateway: string,
  version: string,
  expectedDigest: string,
): Promise<InvariantLegResult>;

export declare function registryManifestUrl(image: string, tag: string): string | null;

export declare function imageLeg(
  fetchImpl: typeof fetch,
  image: string,
  tag: string,
  expectedDigest: string,
): Promise<InvariantLegResult>;

export declare function releaseRecordLeg(
  fetchImpl: typeof fetch,
  repository: string,
  version: string,
  token?: string,
): Promise<InvariantLegResult>;

export declare function fastkvUrlForKey(account: string, key: string): string;

export declare function adoptionVersionUrl(gateway: string): string;

export declare const UNHEALTHY_WATCH_OUTCOMES: string[];

export declare function evaluateAdoptionVersion(
  version: unknown,
  expectedDigest: string,
): { state: "adopted" | "pending" | "unhealthy"; reason: string };

export declare function adoptionLeg(
  fetchImpl: typeof fetch,
  gateway: string,
  expectedDigest: string,
  options?: {
    budgetMs?: number;
    intervalMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<InvariantLegResult & { samples?: number }>;

export declare function adoptionExpectedDigest(
  fetchImpl: typeof fetch,
  account: string,
  gateway: string,
): Promise<string>;

export declare function readPointerDigest(
  fetchImpl: typeof fetch,
  account: string,
  gateway: string,
): Promise<string>;
