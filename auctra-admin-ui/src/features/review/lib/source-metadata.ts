import type { ReviewCaseDetail } from "@/lib/api/types/review";
import { primaryContribution } from "@/features/review/lib/draft";

export function reviewCaseSourceMetadata(
  detail: ReviewCaseDetail,
): NonNullable<ReviewCaseDetail["source"]> {
  if (detail.source?.sourceCode?.trim()) return detail.source;
  const contribution = primaryContribution(detail.contributions);
  if (!contribution) return detail.source ?? {};
  return {
    sourceCode: contribution.sourceCode ?? null,
    sourceId: contribution.sourceId ?? null,
    sourceUrl: contribution.sourceUrl ?? null,
    observedAt: contribution.observedAt ?? null,
    sourcePropertyId:
      contribution.effective?.sourcePropertyId ??
      detail.mergedDraft.sourcePropertyId ??
      null,
  };
}
