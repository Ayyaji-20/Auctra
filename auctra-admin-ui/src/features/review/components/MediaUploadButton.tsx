"use client";

import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { useReviewDraft } from "@/features/review/components/ReviewDraftProvider";
import { sha256HexFromFile } from "@/features/review/lib/file-hash";
import { useToastStore } from "@/stores/toast-store";

type MediaUploadButtonProps = {
  assetKind: "PHOTO" | "DOCUMENT";
  accept: string;
  label?: string;
};

/** Uploads via the admin API route (server-side S3 PUT — no browser CORS). */
export function MediaUploadButton({
  assetKind,
  accept,
  label = "Upload",
}: MediaUploadButtonProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pushToast = useToastStore((state) => state.push);
  const {
    disabled,
    candidateId,
    candidateVersion,
    reviewCaseId,
    setCandidateVersion,
    refresh,
    setMediaBusy,
  } = useReviewDraft();

  async function handleFiles(files: FileList | null) {
    if (!files?.length || !candidateId || disabled || busy) {
      return;
    }
    const file = files[0];
    setBusy(true);
    setMediaBusy?.("upload");
    try {
      const checksumSha256 = await sha256HexFromFile(file);
      const formData = new FormData();
      formData.append("file", file);
      formData.append("version", String(candidateVersion));
      formData.append("assetKind", assetKind);
      formData.append("reviewCaseId", reviewCaseId);
      formData.append("checksumSha256", checksumSha256);

      const response = await fetch(
        `/api/admin/candidates/${candidateId}/upload`,
        { method: "POST", body: formData },
      );
      const payload = (await response.json()) as {
        ok: boolean;
        message: string;
        version?: number;
      };
      if (!payload.ok) {
        pushToast(payload.message || "Couldn't upload the file. Try again.", "error");
        return;
      }
      if (payload.version) {
        setCandidateVersion(payload.version);
      }
      pushToast(
        assetKind === "PHOTO" ? "Image uploaded." : "Document uploaded.",
        "success",
      );
      await refresh();
    } catch {
      pushToast("Couldn't upload the file. Try again.", "error");
    } finally {
      setBusy(false);
      setMediaBusy?.(null);
      if (inputRef.current) {
        inputRef.current.value = "";
      }
    }
  }

  if ((disabled && !busy) || !candidateId) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        disabled={disabled || busy || !candidateId}
        onClick={() => inputRef.current?.click()}
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-ink-300 bg-white px-3 text-xs font-medium text-ink-700 hover:bg-ink-50 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Upload className="size-3.5" />
        {busy ? "Uploading…" : label}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="sr-only"
        onChange={(event) => void handleFiles(event.target.files)}
      />
    </>
  );
}
