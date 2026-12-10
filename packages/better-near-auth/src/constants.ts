export const DEFAULT_DEVICE_LINK_CLIENT_ID = "everything-dev";

/**
 * The CLI device-flow client id recorded by the auth plugin's device-link
 * hook. everything-dev's device-login keeps a tested local copy instead of
 * importing it — the import crashed standalone installs under pnpm 10 (#1435).
 */
export const BOS_CLI_CLIENT_ID = "bos-cli";

export const PASSKEY_WALLET_UNAVAILABLE = "PASSKEY_WALLET_UNAVAILABLE";
