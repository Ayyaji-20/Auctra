"use client";

import { useState } from "react";
import Link from "next/link";
import { AuctraLogo } from "@/components/brand/AuctraLogo";
import { ErrorState } from "@/components/shared/ErrorState";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "@/stores/auth-store";

type SessionUnavailableProps = {
  message: string;
  requestId?: string | null;
};

/** Shown when GET /auth/me fails instead of pretending the user has no roles.
 * Centered recovery screen with Auctra theme styling and working sign-out controls.
 */
export function SessionUnavailable({
  message,
  requestId,
}: SessionUnavailableProps) {
  const [isSigningOut, setIsSigningOut] = useState(false);
  const signOut = useAuthStore((state) => state.signOut);

  async function handleSignOut() {
    setIsSigningOut(true);
    try {
      await signOut();
    } catch {
      await fetch("/api/auth/session", { method: "DELETE" }).catch(() => {});
    } finally {
      window.location.href = "/login?reset=1";
    }
  }

  return (
    <main className="flex min-h-screen min-h-[100dvh] w-full flex-col items-center justify-center bg-ink-25 px-4 py-12">
      <div className="flex w-full max-w-md flex-col items-center">
        <AuctraLogo className="mb-6 text-brand" />

        <div className="w-full rounded-2xl border border-ink-200 bg-white p-6 shadow-sm">
          <ErrorState
            title="Couldn't load your account"
            message={message}
            requestId={requestId}
          />
          <p className="mt-4 text-sm text-ink-600">
            Sign out and sign in again if this continues.
          </p>

          <div className="mt-6 flex flex-col gap-3">
            <Button
              type="button"
              onClick={handleSignOut}
              disabled={isSigningOut}
              className="h-11 w-full rounded-xl bg-brand text-sm font-semibold text-white shadow-sm hover:bg-brand-hover disabled:opacity-75"
            >
              {isSigningOut ? "Signing out…" : "Sign out"}
            </Button>
            <Link
              href="/login?reset=1"
              className="text-center text-sm font-medium text-brand hover:underline"
            >
              Return to login
            </Link>
          </div>
        </div>

        <p className="mt-6 text-center text-xs text-ink-400">
          Auctra internal console · Authorised staff only
        </p>
      </div>
    </main>
  );
}
