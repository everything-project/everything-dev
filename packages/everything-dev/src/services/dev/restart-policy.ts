export interface RestartPolicy {
  readonly maxRestarts: number;
  readonly backoffMs: number;
  readonly jitterFraction: number;
}

export const defaultRestartPolicy: RestartPolicy = {
  maxRestarts: 3,
  backoffMs: 1_000,
  jitterFraction: 0.25,
};

export type FailurePolicy = "tolerant" | "strict";

export const restartDelayMs = (
  policy: RestartPolicy,
  attempt: number,
  random: () => number = Math.random,
): number => {
  const base = policy.backoffMs * 2 ** (attempt - 1);
  const spread = 1 - policy.jitterFraction + 2 * policy.jitterFraction * random();
  return Math.max(0, Math.round(base * spread));
};
