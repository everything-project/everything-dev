const YOCTO_PER_NEAR = 1e24;

/** Formats a yoctoNEAR balance string for display — "≈0" when the parse
 * fails; the raw string is never shown to users. */
export function formatNearBalance(balance: string): string {
  try {
    const near = Number(BigInt(balance)) / YOCTO_PER_NEAR;
    return `${near.toFixed(4)}Ⓝ`;
  } catch {
    return "≈0Ⓝ";
  }
}

/** Below this balance the gasless relay cannot sustain publishes for long. */
export const RELAYER_UNDERFUNDED_NEAR_THRESHOLD = 0.05;

export function isRelayerUnderfunded(balance: string): boolean {
  try {
    return Number(BigInt(balance)) / YOCTO_PER_NEAR < RELAYER_UNDERFUNDED_NEAR_THRESHOLD;
  } catch {
    return true;
  }
}

export interface RelayerFacts {
  accountId: string;
  mode: string;
  balance: string;
  network: string;
  /** Present when the chain read failed — balance is unknown, not zero. */
  balanceReadError?: string;
}
