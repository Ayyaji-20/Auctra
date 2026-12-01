import Link from "next/link";
import { RefreshCw } from "lucide-react";
import type { ReviewCaseDetail } from "@/lib/api/types/review";

export type UpdateOfProperty = {
  publicId: string;
  reference?: string | null;
  status?: string | null;
  /** The case is closed as approved, so the update is already applied. */
  applied?: boolean;
};

/** The existing property an update case will change; null for new properties. */
export function updateOfProperty(
  detail: ReviewCaseDetail,
): UpdateOfProperty | null {
  const property = detail.existingCatalogue?.property;
  if (detail.reviewCase.caseType === "CREATE" || !property?.publicId) {
    return null;
  }
  return {
    publicId: property.publicId,
    reference: property.reference ?? null,
    status: property.status ?? null,
    applied: detail.reviewCase.status === "APPROVED",
  };
}

function wording(status?: string | null) {
  if (status === "ACTIVE")
    return "Already live. Changes go live when a publisher publishes them.";
  if (status === "ARCHIVED") return "Archived. Not on the website.";
  return "Not live yet.";
}

export function UpdateOfPropertyNotice({
  property,
  className,
}: {
  property: UpdateOfProperty | null;
  className?: string;
}) {
  if (!property) return null;
  const note = property.applied
    ? "This update has been applied."
    : wording(property.status);
  const reference = property.reference ?? "property";
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border border-info-200 bg-info-50 px-4 py-2.5 text-sm text-info-800 ${className ?? ""}`}
    >
      <div className="flex min-w-0 items-start gap-2">
        <RefreshCw className="mt-0.5 size-4 shrink-0 text-info-600" />
        <div className="min-w-0">
          <p>
            {property.applied ? "Updated" : "This updates"}{" "}
            <span className="font-semibold">{reference}</span>
          </p>
          <p className="text-xs text-info-700">{note}</p>
        </div>
      </div>
      <Link
        href={`/admin/properties/${property.publicId}`}
        className="inline-flex items-center gap-1 rounded border border-info-200 bg-white px-2.5 py-1 text-xs font-semibold text-info-700 hover:bg-info-50"
      >
        View {reference}
      </Link>
    </div>
  );
}
