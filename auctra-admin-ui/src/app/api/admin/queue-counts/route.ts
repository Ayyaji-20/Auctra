import { NextResponse } from "next/server";
import { getSessionAccess } from "@/lib/api/server-session";
import { loadQueueBadges } from "@/app/admin/_lib/queue-badges.server";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSessionAccess();

  if (session.status === "anonymous") {
    return NextResponse.json(
      { error: "Authentication required" },
      {
        status: 401,
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  }

  if (session.status === "unavailable") {
    return NextResponse.json(
      { error: session.message || "Session information unavailable" },
      {
        status: 503,
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  }

  const result = await loadQueueBadges(
    session.permissions,
    session.groupCodes,
  );

  return NextResponse.json(result, {
    status: 200,
    headers: {
      "Cache-Control": "private, no-store",
    },
  });
}
