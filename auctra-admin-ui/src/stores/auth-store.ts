import { create } from "zustand";
import { LOCKOUT_MS } from "@/config/auth";
import type { SessionProfile } from "@/lib/api/types/session";

export type SignInResult =
  | { status: "ok" }
  | { status: "invalid" }
  | { status: "unavailable" }
  | { status: "rate_limited"; retryAt: number };

type SessionResponse =
  | { profile: SessionProfile }
  | { error: "invalid" }
  | { error: "unavailable" }
  | { error: "rate_limited"; retryAt?: number };

type AuthState = {
  signIn: (email: string, password: string) => Promise<SignInResult>;
  signOut: () => Promise<void>;
};

/** Creates a session through the Next.js auth BFF route. */
async function createSession(email: string, password: string) {
  const response = await fetch("/api/auth/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const payload = (await response.json()) as SessionResponse;
  return { response, payload };
}

/** Clears the httpOnly auth cookies through the Next.js auth BFF route. */
async function clearSessionCookie() {
  await fetch("/api/auth/session", { method: "DELETE" });
}

/**
 * Sign-in and sign-out actions. The operator's profile is not kept here: the admin layout
 * loads it on every request (SessionProfileProvider), so group changes show at once.
 */
export const useAuthStore = create<AuthState>()(() => ({
  /** Signs in through the BFF route and maps API errors onto form state. */
  async signIn(email: string, password: string) {
    const { response, payload } = await createSession(email, password);

    if (
      response.status === 429 &&
      "error" in payload &&
      payload.error === "rate_limited"
    ) {
      return {
        status: "rate_limited",
        retryAt:
          typeof payload.retryAt === "number"
            ? payload.retryAt
            : Date.now() + LOCKOUT_MS,
      };
    }

    if (!response.ok && "error" in payload && payload.error === "unavailable") {
      return { status: "unavailable" };
    }

    if (!response.ok || !("profile" in payload)) {
      return { status: "invalid" };
    }

    return { status: "ok" };
  },

  /** Revokes the server session and clears the cookies. */
  async signOut() {
    await clearSessionCookie();
  },
}));
