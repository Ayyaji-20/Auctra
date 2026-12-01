import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { hasApiBaseUrl } from "@/lib/api/config";
import type { AuthTokens } from "@/lib/api/types/session";
import {
  ACCESS_TOKEN_COOKIE_NAME,
  clearSessionCookies,
  setSessionCookies,
  getAccessTokenCookieOptions,
  getRefreshTokenCookieOptions,
  hasRefreshCookie,
  hasSessionCookie,
  REFRESH_TOKEN_COOKIE_NAME,
  REQUEST_PATH_HEADER,
  SESSION_RETRY_COOKIE_NAME,
} from "@/lib/auth/session";
import { clientIpFrom, refreshTokensOnce } from "@/lib/auth/refresh";
import { resolveReturnTo } from "@/lib/navigation/return-to";

function applySessionCookies(response: NextResponse, tokens: AuthTokens) {
  setSessionCookies(response.cookies, tokens);
  return response;
}

/** Redirects unsigned visitors away from /admin and signed-in users away from /login. */
export async function proxy(request: NextRequest) {
  const access = request.cookies.get(ACCESS_TOKEN_COOKIE_NAME)?.value;
  const refresh = request.cookies.get(REFRESH_TOKEN_COOKIE_NAME)?.value;
  let hasSession = hasSessionCookie(access);
  const canRefresh = hasRefreshCookie(refresh);
  const { pathname } = request.nextUrl;
  const returnTo = resolveReturnTo(
    request.nextUrl.searchParams.get("from") ?? undefined,
    "/admin",
  );
  let renewed: AuthTokens | null = null;

  // The admin layout found the access token rejected; pages cannot write cookies, so
  // try one refresh here and go back, or clear the session and ask for a sign-in.
  if (pathname === "/login" && request.nextUrl.searchParams.has("expired")) {
    const retried = request.cookies.has(SESSION_RETRY_COOKIE_NAME);
    const tokens =
      canRefresh && !retried && hasApiBaseUrl()
        ? await refreshTokensOnce(refresh as string, clientIpFrom(request.headers))
        : null;
    if (tokens) {
      const response = applySessionCookies(
        NextResponse.redirect(new URL(returnTo, request.url)),
        tokens,
      );
      response.cookies.set(SESSION_RETRY_COOKIE_NAME, "1", {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 30,
      });
      return response;
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("from", returnTo);
    const response = NextResponse.redirect(loginUrl);
    clearSessionCookies(response.cookies);
    return response;
  }

  if (!hasSession && canRefresh && hasApiBaseUrl()) {
    renewed = await refreshTokensOnce(
      refresh as string,
      clientIpFrom(request.headers),
    );
    if (renewed) {
      hasSession = true;
      request.cookies.set(ACCESS_TOKEN_COOKIE_NAME, renewed.accessToken);
      request.cookies.set(REFRESH_TOKEN_COOKIE_NAME, renewed.refreshToken);
    }
  }

  function finish(response: NextResponse) {
    return renewed ? applySessionCookies(response, renewed) : response;
  }

  const isLoginReset =
    pathname === "/login" &&
    (request.nextUrl.searchParams.has("force") ||
      request.nextUrl.searchParams.has("reset") ||
      request.nextUrl.searchParams.has("clear"));

  if (isLoginReset) {
    const response = NextResponse.next();
    clearSessionCookies(response.cookies);
    return response;
  }

  if (pathname === "/sign-in") {
    return finish(NextResponse.redirect(new URL("/login", request.url)));
  }

  if (pathname.startsWith("/admin") && !hasSession) {
    // Server actions POST to the same URL; redirecting them to /login breaks the
    // action protocol and surfaces "An unexpected response was received".
    const isServerAction = request.headers.has("next-action");
    if (isServerAction) {
      return finish(NextResponse.next());
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("from", pathname);
    return finish(NextResponse.redirect(loginUrl));
  }

  if (pathname === "/login" && hasSession) {
    return finish(NextResponse.redirect(new URL(returnTo, request.url)));
  }

  if (pathname === "/" && hasSession) {
    return finish(NextResponse.redirect(new URL("/admin", request.url)));
  }

  if (pathname === "/" && !hasSession) {
    return finish(NextResponse.redirect(new URL("/login", request.url)));
  }

  request.headers.set(REQUEST_PATH_HEADER, pathname + request.nextUrl.search);
  return finish(NextResponse.next({ request: { headers: request.headers } }));
}

export const config = {
  matcher: ["/", "/login", "/sign-in", "/admin/:path*"],
};
