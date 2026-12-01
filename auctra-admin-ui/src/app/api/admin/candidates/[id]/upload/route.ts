import { NextResponse } from "next/server";
import { isApiError } from "@/lib/api/errors";
import { friendlyError } from "@/lib/ui/friendly-notice";
import {
  completeCandidateDocumentUpload,
  mintCandidateDocumentUploadUrl,
} from "@/features/review/api/candidate-upload";
import { getServerAccessToken } from "@/lib/api/server-session";

type RouteContext = {
  params: Promise<{ id: string }>;
};

/** Server-side upload proxy — mint presign, PUT to S3, attach to candidate. */
export async function POST(request: Request, context: RouteContext) {
  const accessToken = await getServerAccessToken();
  if (!accessToken) {
    return NextResponse.json(
      { ok: false, message: "Sign in to continue." },
      { status: 401 },
    );
  }

  const { id: candidateId } = await context.params;
  const formData = await request.formData();
  const file = formData.get("file");
  const version = Number(formData.get("version"));
  const assetKind = String(formData.get("assetKind") ?? "");
  const reviewCaseId = String(formData.get("reviewCaseId") ?? "");

  if (!(file instanceof File) || !Number.isInteger(version) || version < 1) {
    return NextResponse.json(
      { ok: false, message: "Couldn't upload that file. Try again." },
      { status: 400 },
    );
  }
  if (assetKind !== "PHOTO" && assetKind !== "DOCUMENT") {
    return NextResponse.json(
      { ok: false, message: "Choose a photo or a document." },
      { status: 400 },
    );
  }

  try {
    const checksumField = formData.get("checksumSha256");
    const checksumSha256 =
      typeof checksumField === "string" ? checksumField : undefined;

    if (!checksumSha256) {
      return NextResponse.json(
        { ok: false, message: "Couldn't read that file. Try again." },
        { status: 400 },
      );
    }

    const mint = await mintCandidateDocumentUploadUrl(candidateId, {
      version,
      assetKind,
      originalFilename: file.name,
      mimeType: file.type || "application/octet-stream",
      byteSize: file.size,
      checksumSha256,
    });

    const body = Buffer.from(await file.arrayBuffer());
    const uploadResponse = await fetch(mint.uploadUrl, {
      method: mint.uploadMethod,
      headers: mint.uploadHeaders,
      body,
    });
    if (!uploadResponse.ok) {
      return NextResponse.json(
        {
          ok: false,
          message: "Couldn't upload the file. Try again.",
        },
        { status: 502 },
      );
    }

    const result = await completeCandidateDocumentUpload(candidateId, {
      version,
      assetId: mint.assetId,
      checksumSha256,
      byteSize: file.size,
    });

    if (reviewCaseId) {
      const { revalidatePath } = await import("next/cache");
      revalidatePath(`/admin/review/${reviewCaseId}`);
      revalidatePath("/admin/review");
    }

    return NextResponse.json({
      ok: true,
      message: "File uploaded.",
      version: result.candidate.version,
    });
  } catch (error) {
    const message = friendlyError(error, "Couldn't upload the file. Try again.");
    const status = isApiError(error) ? error.status : 500;
    return NextResponse.json({ ok: false, message }, { status });
  }
}
