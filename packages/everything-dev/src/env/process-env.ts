export const getProcessEnv = (key: string): string | undefined => process.env[key];

export const setProcessEnv = (key: string, value: string): void => {
  process.env[key] = value;
};

export const deleteProcessEnv = (key: string): void => {
  delete process.env[key];
};

export const processEnvRecord = (): Record<string, string | undefined> => process.env;

/**
 * The operator-supplied environment: shell exports ∪ `.env`-file values
 * (dotenv loads without overriding existing keys, so the union is just the
 * post-load `process.env`). Consumers use it to decide what still needs
 * conventional generation — see `InfraInput.operatorEnv`.
 */
export const operatorEnvRecord = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] != null),
  );

/**
 * The dev session's stand-in for the universal image's identity env: a
 * `bos dev` runtime has an account and gateway like any other, but nothing
 * exports `BOS_ACCOUNT`/`BOS_GATEWAY` for it, so every namespace-scoped
 * guard reads "own namespace unknown" and refuses the runtime's own
 * operator. Seeded from the authored config unless the operator set them.
 */
export function devRuntimeIdentityEnv(
  runtimeConfig: { account?: string | null; domain?: string | null },
  operatorEnv: Record<string, string | undefined>,
): Record<string, string> {
  const env: Record<string, string> = {};
  if (runtimeConfig.account && !operatorEnv.BOS_ACCOUNT) {
    env.BOS_ACCOUNT = runtimeConfig.account;
  }
  if (runtimeConfig.domain && !operatorEnv.BOS_GATEWAY) {
    env.BOS_GATEWAY = runtimeConfig.domain;
  }
  return env;
}
