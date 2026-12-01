import {
  ACCESS_TOKEN_COOKIE_NAME,
  ACCESS_TOKEN_MAX_AGE_SECONDS,
  REFRESH_TOKEN_COOKIE_NAME,
  REFRESH_TOKEN_MAX_AGE_SECONDS,
} from "@/config/auth";

type CookieOptions = {
  httpOnly: boolean;
  sameSite: "lax";
  path: string;
  secure: boolean;
  maxAge: number;
};

/** Shared httpOnly cookie defaults for auth tokens. */
function baseCookieOptions(maxAge: number): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge,
  };
}

/** Cookie options for the short-lived access token. */
export function getAccessTokenCookieOptions() {
  return baseCookieOptions(ACCESS_TOKEN_MAX_AGE_SECONDS);
}

/** Cookie options for the rotating refresh token. */
export function getRefreshTokenCookieOptions() {
  return baseCookieOptions(REFRESH_TOKEN_MAX_AGE_SECONDS);
}

export { ACCESS_TOKEN_COOKIE_NAME, REFRESH_TOKEN_COOKIE_NAME };

type CookieWriter = {
  set(name: string, value: string, options?: CookieOptions): unknown;
  delete(name: string): unknown;
};

/** Stores a new or rotated token pair (proxy responses, route handlers, server actions). */
export function setSessionCookies(
  cookies: CookieWriter,
  tokens: { accessToken: string; refreshToken: string },
) {
  cookies.set(ACCESS_TOKEN_COOKIE_NAME, tokens.accessToken, getAccessTokenCookieOptions());
  cookies.set(REFRESH_TOKEN_COOKIE_NAME, tokens.refreshToken, getRefreshTokenCookieOptions());
}

export function clearSessionCookies(cookies: CookieWriter) {
  cookies.delete(ACCESS_TOKEN_COOKIE_NAME);
  cookies.delete(REFRESH_TOKEN_COOKIE_NAME);
}

/** Request header the proxy sets to the page path, so the admin layout can return there after sign-in. */
export const REQUEST_PATH_HEADER = "x-auctra-path";

/** Set for a few seconds after an expired-session refresh, so a second rejection goes to sign-in instead of looping. */
export const SESSION_RETRY_COOKIE_NAME = "auctra_admin_session_retry";

/** True when the request carries a human access token cookie. */
export function hasSessionCookie(value: string | undefined): boolean {
  return Boolean(value?.startsWith("at_"));
}

/** True when the request still has a rotatable refresh token. */
export function hasRefreshCookie(value: string | undefined): boolean {
  return Boolean(value?.startsWith("rt_"));
}
