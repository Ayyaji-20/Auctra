import type { ReactNode } from "react";
import { SessionUnavailable } from "@/components/shared/SessionUnavailable";
import { getSessionAccess } from "@/lib/api/server-session";

/** Shown when the signed-in operator lacks the permission for this screen. */
export function AdminPermissionDenied() {
  return (
    <div className="py-16 text-center">
      <h2 className="text-lg font-semibold text-foreground">Not authorized</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Your permissions do not include this area.
      </p>
    </div>
  );
}

/** Returns a block screen, or null when the session may render the page. */
export async function requireAdminPermission(
  allowed: (permissions: string[]) => boolean,
): Promise<ReactNode | null> {
  const session = await getSessionAccess();
  if (session.status !== "ok") {
    return (
      <SessionUnavailable
        message={
          session.status === "unavailable"
            ? session.message
            : "Sign in to continue."
        }
        requestId={session.status === "unavailable" ? session.requestId : null}
      />
    );
  }
  if (!allowed(session.permissions)) {
    return <AdminPermissionDenied />;
  }
  return null;
}
