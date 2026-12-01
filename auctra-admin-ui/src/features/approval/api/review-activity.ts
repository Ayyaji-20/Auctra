import { apiRequestAuthed } from "@/lib/api/authenticated-request";
import type { ReviewActivityPage } from "@/lib/api/types/activity";
import type { ReviewSubjectKind } from "@/lib/api/types/approval";

export function getReviewActivity(
  id: string,
  kind: ReviewSubjectKind,
  cursor: string,
) {
  return apiRequestAuthed<ReviewActivityPage>(
    `/api/v1/operations/reviewCases/${encodeURIComponent(id)}/activity`,
    { searchParams: { subjectKind: kind, cursor } },
  );
}
