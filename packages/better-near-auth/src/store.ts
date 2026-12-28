import type { WritableAtom } from "nanostores";

export type NearNetwork = "mainnet" | "testnet";

export type NearState = {
  accountId: string | null;
  publicKey: string | null;
  networkId: string;
} | null;

export type GasKeyState = {
  accountId: string;
  publicKey: string;
  networkId: NearNetwork;
  balance: string | null;
  numNonces: number | null;
} | null;

export type NearClientAtoms = {
  nearState: WritableAtom<NearState>;
  walletConnected: WritableAtom<boolean>;
  activeNetwork: WritableAtom<NearNetwork>;
  gasKeyState: WritableAtom<GasKeyState>;
};

export type NearAtomsSource = {
  $store?: { atoms?: Record<string, WritableAtom<unknown>> } | null;
};

export function getNearAtoms(client: NearAtomsSource): NearClientAtoms {
  const atoms = client?.$store?.atoms;
  const requireAtom = (key: keyof NearClientAtoms, isShapeOf: (value: unknown) => boolean) => {
    const atom = atoms?.[key];
    if (!atom || !isShapeOf(atom.get())) {
      throw new Error("Missing near atoms — add siwnClient() to your createAuthClient plugins");
    }
    return atom;
  };
  return {
    nearState: requireAtom("nearState", (value) => value === null || typeof value === "object"),
    walletConnected: requireAtom("walletConnected", (value) => typeof value === "boolean"),
    activeNetwork: requireAtom(
      "activeNetwork",
      (value) => value === "mainnet" || value === "testnet",
    ),
    gasKeyState: requireAtom("gasKeyState", (value) => value === null || typeof value === "object"),
  } as NearClientAtoms;
}

/**
 * Read the primary SIWN-linked account ID (`session.user.nearAccount`) from a
 * better-auth session-atom value. The `nearAccount` field is populated by an
 * `after` hook on `GET /auth/session`, so it is not part of the inferred
 * session user type — this helper narrows it in one place, shared by
 * `getAccountId()` and the React hooks.
 */
export function readSessionNearAccountId(session: unknown): string | null {
  const accountId = (
    session as { data?: { user?: { nearAccount?: { accountId?: unknown } } } } | null | undefined
  )?.data?.user?.nearAccount?.accountId;
  return typeof accountId === "string" ? accountId : null;
}
