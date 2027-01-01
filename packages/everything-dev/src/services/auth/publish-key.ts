/** The FC methods a publish key is scoped to. */
export const PUBLISH_FUNCTION_NAMES = ["__fastdata_kv"];

/** The allowance a freshly minted publish key gets when the caller names none.
 * Deliberately minimal (#1971 review): a publish's attached gas is ~0.003 NEAR
 * (30 TGas at the 1e14 yocto/gas ceiling), so 0.05 NEAR covers ~16 publishes —
 * plenty for the interactive loop, and an exhausted key is a re-mint, not a
 * security event. Raise per-key via the explicit-allowance mint path. */
export const PUBLISH_KEY_DEFAULT_ALLOWANCE = "0.05NEAR";
