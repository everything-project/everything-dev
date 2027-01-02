import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import type { Zot } from "./src/zot-worker.ts";

// The base runtime's CDN domain (cdn.everything.dev); a sovereign base overrides it via env.
export const BUNDLE_CDN_DOMAIN = process.env.BOS_BUNDLE_CDN_DOMAIN ?? "cdn.everything.dev";

const bucketName = process.env.BOS_STORAGE_BUCKET ?? "everything-bundles";

// The stack name is Alchemy's state namespace. Renamed from CityNodeInfra to
// EverythingDev (2027-01-02) as part of the tenant-registry work: the existing
// cloud resources (Bundles bucket, zot container, ZotRegistry worker) were
// migrated with `alchemy deploy --adopt`, which re-imports them into the new
// namespace instead of recreating them.
export default Alchemy.Stack(
  "EverythingDev",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const { accountId } = yield* Cloudflare.CloudflareEnvironment;

    const _bucket = yield* Cloudflare.R2.Bucket("Bundles", {
      name: bucketName,
      domains: [{ name: BUNDLE_CDN_DOMAIN }],
      // Declared here so alchemy owns it — an undeclared setting gets wiped
      // on every reconcile (this exact wipe bit us on 2027-01-02).
      cors: [
        {
          allowedOrigins: ["*"],
          allowedMethods: ["GET", "HEAD"],
          allowedHeaders: ["*"],
          exposeHeaders: ["etag"],
          maxAgeSeconds: 86400,
        },
      ],
    }).pipe(RemovalPolicy.retain());

    // The tenant artifact registry's storage (zot, plan 126 addendum D9) —
    // separate bucket from the legacy bundle path so the migration can delete
    // one without touching the other.
    const zotBucket = yield* Cloudflare.R2.Bucket("ZotArtifacts", {
      name: process.env.BOS_OCI_STORAGE_BUCKET ?? "everything-oci-artifacts",
    }).pipe(RemovalPolicy.retain());

    // The tenant artifact registry (plan 126 addendum D9): zot as a Cloudflare
    // Container over the everything-oci-artifacts bucket, on the
    // registry.everything.dev custom domain. The registry's config (with the
    // bucket-scoped S3 credential) and htpasswd are baked into the image from
    // infra/zot — gitignored, documented by config.example.json.
    const ZotContainer = Cloudflare.Container<Zot>("Zot", {
      context: "./zot",
      dockerfile: "Dockerfile",
      instanceType: "basic",
    });

    const ZotRegistryWorker = yield* Cloudflare.Worker("ZotRegistry", {
      main: "./src/zot-worker.ts",
      domains: [{ name: "registry.everything.dev", zoneName: "everything.dev" }],
      env: {
        Zot: ZotContainer,
      },
    });

    return {
      bucketName,
      domain: BUNDLE_CDN_DOMAIN,
      zotRegistryUrl: ZotRegistryWorker.url,
      zot: {
        bucketName: zotBucket.name,
      },
    };
  }),
);
