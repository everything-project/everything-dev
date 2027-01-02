import { Container, getContainer } from "@cloudflare/containers";
import type { Worker } from "../alchemy.run.ts";
import type * as Cloudflare from "@alchemy.run/cloudflare";

/**
 * The tenant artifact registry's DO class (plan 126 addendum D9): one zot
 * container, always awake, every request proxied to its registry port.
 * zot handles auth (htpasswd challenge) and storage (R2 S3 driver) itself —
 * this class is transport only.
 */
export class Zot extends Container {
  defaultPort = 5000;
  // A registry must be reachable for every push and pull — never sleep.
  sleepAfter = "never";
}

export default {
  async fetch(request: Request, env: Cloudflare.InferEnv<typeof Worker>): Promise<Response> {
    return getContainer(env.Zot, "default").fetch(request);
  },
};
