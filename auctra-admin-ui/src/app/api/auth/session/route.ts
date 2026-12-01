import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { LOCKOUT_MS } from "@/config/auth";
import { hasApiBaseUrl } from "@/lib/api/config";
import { isApiError } from "@/lib/api/errors";
import {
  getHumanProfile,
  loginHuman,
  logoutHuman,
} from "@/lib/api/resources/auth";
import { toSessionProfile } from "@/lib/auth/profile";
import {
  REFRESH_TOKEN_COOKIE_NAME,
  clearSessionCookies,
  setSessionCookies,
} from "@/lib/auth/session";
import { clientIpFrom } from "@/lib/auth/refresh";

/** Signs in against the Auctra API and sets session cookies. */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid" }, { status: 400 });
  }

  if (
    typeof body !== "object" ||
    body === null ||
    !("email" in body) ||
    !("password" in body) ||
    typeof (body as Record<string, unknown>).email !== "string" ||
    typeof (body as Record<string, unknown>).password !== "string"
  ) {
    return NextResponse.json({ error: "invalid" }, { status: 400 });
  }

  const email = (body as { email: string; password: string }).email.trim();
  const password = (body as { email: string; password: string }).password;

  if (!email || !password) {
    return NextResponse.json({ error: "invalid" }, { status: 400 });
  }

  if (!hasApiBaseUrl()) {
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }

  try {
    const tokens = await loginHuman(
      { email, password },
      clientIpFrom(request.headers),
    );
    const humanProfile = await getHumanProfile(tokens.accessToken);
    setSessionCookies(await cookies(), tokens);
    return NextResponse.json({
      profile: toSessionProfile(humanProfile),
    });
  } catch (error) {
    if (isApiError(error)) {
      if (error.code === "RATE_LIMITED" || error.status === 429) {
        return NextResponse.json(
          { error: "rate_limited", retryAt: Date.now() + LOCKOUT_MS },
          { status: 429 },
        );
      }
      if (error.status === 401 || error.code === "AUTHENTICATION_REQUIRED") {
        return NextResponse.json({ error: "invalid" }, { status: 401 });
      }
    }
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
}

/** Clears auth cookies immediately and best-effort revokes the refresh token. */
export async function DELETE() {
  const jar = await cookies();
  const refreshToken = jar.get(REFRESH_TOKEN_COOKIE_NAME)?.value;

  clearSessionCookies(jar);

  if (refreshToken?.startsWith("rt_")) {
    void logoutHuman(refreshToken).catch(() => {
      // Session is already cleared locally when the API revoke fails.
    });
  }

  return NextResponse.json({ ok: true });
}
