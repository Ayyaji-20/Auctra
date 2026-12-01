import { cookies, headers } from "next/headers";
import { hasApiBaseUrl } from "@/lib/api/config";
import { isApiError, isAuthFailure } from "@/lib/api/errors";
import { friendlyError } from "@/lib/ui/friendly-notice";
import { getHumanProfile } from "@/lib/api/resources/auth";
import { clientIpFrom, refreshTokensOnce } from "@/lib/auth/refresh";
import type { HumanProfile } from "@/lib/api/types/session";
import {
  ACCESS_TOKEN_COOKIE_NAME,
  getRefreshTokenCookieOptions,
  REFRESH_TOKEN_COOKIE_NAME,
  setSessionCookies,
} from "@/lib/auth/session";

export type SessionProfileFields = Pick<
  HumanProfile,
  "email" | "displayName" | "groupCodes" | "groups" | "permissions"
>;

export type SessionAccess =
  | { status: "anonymous" }
  | { status: "unavailable"; message: string; requestId: string | null }
  | ({ status: "ok" } & SessionProfileFields);


/** Reads the httpOnly access token for server-side API calls. */
export async function getServerAccessToken() {
  const jar = await cookies();
  return jar.get(ACCESS_TOKEN_COOKIE_NAME)?.value ?? null;
}

function toProfileFields(profile: HumanProfile): SessionProfileFields {
  return {
    email: profile.email,
    displayName: profile.displayName,
    groupCodes: profile.groupCodes,
    groups: profile.groups ?? [],
    permissions: profile.permissions,
  };
}

function unavailable(error: unknown): SessionAccess {
  return {
    status: "unavailable",
    message: friendlyError(error, "Couldn't load your account. Try again."),
    requestId: isApiError(error) ? error.requestId : null,
  };
}

/** Loads groups and permissions, or explains why the session cannot be used. */
export async function getSessionAccess(): Promise<SessionAccess> {
  let accessToken = await getServerAccessToken();
  if (!accessToken) {
    accessToken = await refreshSessionTokens();
    if (!accessToken) {
      return { status: "anonymous" };
    }
  }

  try {
    return { status: "ok", ...toProfileFields(await getHumanProfile(accessToken)) };
  } catch (error) {
    if (!isAuthFailure(error)) {
      return unavailable(error);
    }
    const refreshed = await refreshSessionTokens();
    if (!refreshed) {
      return { status: "anonymous" };
    }
    try {
      return {
        status: "ok",
        ...toProfileFields(await getHumanProfile(refreshed)),
      };
    } catch (retryError) {
      return unavailable(retryError);
    }
  }
}

/** Loads group codes and permissions for route gating.
 * Prefer {@link getSessionAccess} when you must distinguish `/me` failure from empty roles.
 */
export async function getSessionProfile(): Promise<SessionProfileFields | null> {
  const access = await getSessionAccess();
  if (access.status !== "ok") {
    return null;
  }
  return {
    email: access.email,
    displayName: access.displayName,
    groupCodes: access.groupCodes,
    groups: access.groups,
    permissions: access.permissions,
  };
}

/**
 * Rotates tokens and saves them in the httpOnly cookies. Returns null on failure, and
 * while a page is rendering: cookies cannot be written there, and a rotation whose new
 * refresh token is not saved would log the operator out on the next refresh. The proxy
 * refreshes before pages render; route handlers and server actions refresh here.
 */
export async function refreshSessionTokens() {
  if (!hasApiBaseUrl()) {
    return null;
  }

  const jar = await cookies();
  const refreshToken = jar.get(REFRESH_TOKEN_COOKIE_NAME)?.value;
  if (!refreshToken?.startsWith("rt_") || !canWriteCookies(jar, refreshToken)) {
    return null;
  }

  const tokens = await refreshTokensOnce(
    refreshToken,
    clientIpFrom(await headers()),
  );
  if (!tokens) {
    return null;
  }
  setSessionCookies(jar, tokens);
  return tokens.accessToken;
}

/** Next.js throws on cookie writes during rendering; rewriting the current value is the only probe. */
function canWriteCookies(
  jar: Awaited<ReturnType<typeof cookies>>,
  refreshToken: string,
) {
  try {
    jar.set(REFRESH_TOKEN_COOKIE_NAME, refreshToken, getRefreshTokenCookieOptions());
    return true;
  } catch {
    return false;
  }
}
