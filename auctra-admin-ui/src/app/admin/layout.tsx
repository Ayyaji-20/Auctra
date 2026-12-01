import type { ReactNode } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { REQUEST_PATH_HEADER } from "@/lib/auth/session";
import { AdminShell } from "@/components/layout/AdminShell";
import { SessionUnavailable } from "@/components/shared/SessionUnavailable";
import { getSessionAccess } from "@/lib/api/server-session";
import { loadQueueBadges } from "@/app/admin/_lib/queue-badges.server";
import { toSessionProfile } from "@/lib/auth/profile";

export const metadata: Metadata = {
  title: "Admin",
};

/** Wraps every /admin page in the responsive shell with live queue badges. */
export default async function AdminLayout({
  children,
}: {
  children: ReactNode;
}) {
  const session = await getSessionAccess();

  if (session.status === "anonymous") {
    const path = (await headers()).get(REQUEST_PATH_HEADER) ?? "/admin";
    redirect(`/login?expired=1&from=${encodeURIComponent(path)}`);
  }

  if (session.status !== "ok") {
    return (
      <SessionUnavailable
        message={session.message}
        requestId={session.requestId}
      />
    );
  }

  const initialResult = await loadQueueBadges(
    session.permissions,
    session.groupCodes,
  );

  return (
    <AdminShell initialQueueBadges={initialResult} profile={toSessionProfile(session)}>
      {children}
    </AdminShell>
  );
}
