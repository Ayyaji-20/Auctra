import type {
  PossiblePropertyMatch,
  ReviewCaseDetail,
} from "@/lib/api/types/review";
import Link from "next/link";
import { Copy } from "lucide-react";
import { withReturnTo } from "@/lib/navigation/return-to";

type ReviewMatchesProps = {
  matches: PossiblePropertyMatch[];
  detail?: ReviewCaseDetail;
  returnTo?: string;
};

/**
 * Minimal duplicate review case notice:
 * Strictly limited to other open review cases.
 */
export function ReviewMatches({ matches, returnTo }: ReviewMatchesProps) {
  // Limited strictly to duplicate review cases (REV-XXXX)
  const caseMatches = matches.filter(
    (match) =>
      match.kind === "REVIEW_CASE" ||
      Boolean(match.reviewCaseId) ||
      Boolean(match.reviewReference),
  );

  if (caseMatches.length === 0) {
    return null;
  }

  return (
    <section id="review-possible-matches" className="flex flex-col gap-2">
      {caseMatches.map((match) => {
        const refLabel =
          match.reviewReference ??
          (match.publicId
            ? `REV-${match.publicId.slice(0, 6)}`
            : "Review Case");

        const rawHref = `/admin/review/${match.reviewCaseId ?? match.propertyId}`;
        const targetHref = returnTo ? withReturnTo(rawHref, returnTo) : rawHref;

        return (
          <div
            key={match.propertyId + (match.reviewCaseId ?? "")}
            className="flex items-center justify-between rounded-lg border border-info-200 bg-info-50 px-4 py-2.5 text-sm text-info-800"
          >
            <div className="flex items-center gap-2">
              <Copy className="h-4 w-4 shrink-0 text-info-600" />
              <span>
                Possible duplicate of{" "}
                <span className="font-semibold text-info-800">
                  {refLabel}
                </span>
              </span>
            </div>
            <Link
              href={targetHref}
              className="inline-flex items-center gap-1 rounded border border-info-200 bg-white px-2.5 py-1 text-xs font-semibold text-info-700 hover:bg-info-50"
            >
              <span>Open {refLabel}</span>
            </Link>
          </div>
        );
      })}
    </section>
  );
}
