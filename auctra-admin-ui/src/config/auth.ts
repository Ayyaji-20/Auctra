export const LOCKOUT_MS = 60_000;
export const ACCESS_TOKEN_COOKIE_NAME = "auctra_admin_access";
export const REFRESH_TOKEN_COOKIE_NAME = "auctra_admin_refresh";
/**
 * One minute shorter than the API's 15-minute access token, so the cookie is gone (and
 * the proxy refreshes) before the API would reject the token.
 */
export const ACCESS_TOKEN_MAX_AGE_SECONDS = 900 - 60;
/** Matches the API default refresh-token TTL. */
export const REFRESH_TOKEN_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;