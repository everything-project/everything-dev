import { Container, getContainer } from "@cloudflare/containers";

/**
 * The tenant artifact registry's DO class (plan 126 addendum D9): one zot
 * container, always awake, every request proxied to its registry port.
 * zot handles auth (htpasswd challenge) and storage (R2 S3 driver) itself —
 * this class is transport only.
 */
export class Zot extends Container {
  defaultPort = 5000;
  // A registry must be reachable for every push and pull — never sleep.
  // (@cloudflare/containers parses \d+[smh]; ~114 years is "never".)
  sleepAfter = "999999h";
}

interface ZotWorkerEnv {
  Zot: {
    get(id: string): { fetch(request: Request): Promise<Response> };
  };
}

export default {
  async fetch(request: Request, env: ZotWorkerEnv): Promise<Response> {
    try {
      return await getContainer(env.Zot, "default").fetch(request);
    } catch (error) {
      return new Response(
        `zot proxy error: ${error instanceof Error ? error.message : String(error)}`,
        { status: 500 },
      );
    }
  },
};
