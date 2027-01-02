import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import type { Zot } from "./src/zot-worker.ts";

// The base runtime's CDN domain (cdn.everything.dev); a sovereign base overrides it via env.
export const BUNDLE_CDN_DOMAIN = process.env.BOS_BUNDLE_CDN_DOMAIN ?? "cdn.everything.dev";

const bucketName = process.env.BOS_STORAGE_BUCKET ?? "everything-bundles";

// KEEP: the stack name is Alchemy's state namespace. The deployed bucket and token
// are recorded under it, so a rename makes Alchemy see an empty stack and recreate both.
export default Alchemy.Stack(
  "CityNodeInfra",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const { accountId } = yield* Cloudflare.CloudflareEnvironment;

    const bucket = yield* Cloudflare.R2.Bucket("Bundles", {
      name: bucketName,
      domains: [{ name: BUNDLE_CDN_DOMAIN }],
    }).pipe(RemovalPolicy.retain());

    const s3Token = yield* Cloudflare.ApiToken.AccountApiToken("BundlesS3", {
      name: "everything-bundles-s3",
      accountId,
      policies: Output.map(bucket.id, (bucketId) => [
        {
          effect: "allow" as const,
          permissionGroups: [
            "Workers R2 Storage Bucket Item Read",
            "Workers R2 Storage Bucket Item Write",
          ],
          resources: {
            // accountId/bucketId are alchemy Output proxies at code time;
            // String() would capture the proxy, not the resolved value.
            // eslint-disable-next-line typescript/restrict-template-expressions
            [`com.cloudflare.edge.r2.bucket.${accountId}/${bucketId}`]: "*",
          },
        },
      ]),
    });

    // The tenant artifact registry's storage (zot, plan 126 addendum D9) —
    // separate bucket from the legacy bundle path so the migration can delete
    // one without touching the other.
    const zotBucket = yield* Cloudflare.R2.Bucket("ZotArtifacts", {
      name: process.env.BOS_OCI_STORAGE_BUCKET ?? "everything-oci-artifacts",
    }).pipe(RemovalPolicy.retain());

    const zotS3Token = yield* Cloudflare.ApiToken.AccountApiToken("ZotArtifactsS3", {
      name: "everything-oci-artifacts-s3",
      accountId,
      policies: Output.map(zotBucket.id, (bucketId) => [
        {
          effect: "allow" as const,
          permissionGroups: [
            "Workers R2 Storage Bucket Item Read",
            "Workers R2 Storage Bucket Item Write",
          ],
          resources: {
            // eslint-disable-next-line typescript/restrict-template-expressions
            [`com.cloudflare.edge.r2.bucket.${accountId}/${bucketId}`]: "*",
          },
        },
      ]),
    });

    // The tenant artifact registry (plan 126 addendum D9): zot as a Cloudflare
    // Container over the everything-oci-artifacts bucket. The registry's config
    // (with the bucket-scoped S3 credential) and htpasswd are baked into the
    // image from infra/zot — gitignored, documented by config.example.json.
    const ZotContainer = Cloudflare.Container<Zot>("Zot", {
      context: "./zot",
      dockerfile: "Dockerfile",
      instanceType: "basic",
    });

    const ZotRegistryWorker = yield* Cloudflare.Worker("ZotRegistry", {
      main: "./src/zot-worker.ts",
      env: {
        Zot: ZotContainer,
      },
    });

    return {
      bucketName,
      domain: BUNDLE_CDN_DOMAIN,
      zotWorkerUrl: ZotRegistryWorker.url,
      bucketName,
      domain: BUNDLE_CDN_DOMAIN,
      s3Endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      s3Region: "auto",
      s3AccessKeyId: s3Token.tokenId,
      s3SecretAccessKey: s3Token.value,
      zot: {
        bucketName: zotBucket.name,
        s3Endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
        s3Region: "auto",
        s3AccessKeyId: zotS3Token.tokenId,
        s3SecretAccessKey: zotS3Token.value,
      },
    };
  }),
);


