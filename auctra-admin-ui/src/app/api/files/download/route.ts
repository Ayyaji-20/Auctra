import { NextResponse } from "next/server";
import {
  isAllowedFileDownloadUrl,
  sanitizeDownloadFilename,
} from "@/lib/files/download-proxy";
import { getSessionAccess } from "@/lib/api/server-session";

/** Proxies asset downloads server-side so browser CORS does not block S3/LocalStack. */
export async function GET(request: Request) {
  const sessionAccess = await getSessionAccess();
  if (sessionAccess.status === "anonymous") {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (sessionAccess.status === "unavailable") {
    return NextResponse.json(
      { error: "Authentication service unavailable", detail: sessionAccess.message },
      { status: 503 },
    );
  }

  const { searchParams } = new URL(request.url);
  const targetUrl = searchParams.get("url");
  const fileName = sanitizeDownloadFilename(
    searchParams.get("fileName") ?? "download",
  );

  if (!targetUrl) {
    return NextResponse.json({ error: "missing url" }, { status: 400 });
  }

  if (!isAllowedFileDownloadUrl(targetUrl)) {
    return NextResponse.json({ error: "forbidden host" }, { status: 403 });
  }

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return NextResponse.json(
      { error: "upstream download failed" },
      { status: 502 },
    );
  }

  if (!upstream.ok) {
    return NextResponse.json(
      { error: `upstream failed (${upstream.status})` },
      { status: 502 },
    );
  }

  const headers = new Headers();
  const contentType = upstream.headers.get("content-type");
  if (contentType) {
    headers.set("Content-Type", contentType);
  }
  headers.set(
    "Content-Disposition",
    `attachment; filename="${fileName.replace(/"/g, "_")}"`,
  );

  return new NextResponse(upstream.body, { status: 200, headers });
}
