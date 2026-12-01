import type { RetainedApproval } from '@prisma/client'
import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'

import { z } from 'zod'
import { canonicalRequestHash } from '../../../../shared/canonicalHash'

export const retainedReviewersSchema = z
  .array(
    z.object({
      groupId: z.string().uuid(),
      level: z.number().int().positive(),
      actorUserId: z.string().uuid(),
      decidedAt: z.string().datetime(),
      sourceStepId: z.string().uuid()
    })
  )
  .min(1)
  .refine(
    (reviewers) =>
      new Set(reviewers.map((item) => item.groupId)).size === reviewers.length,
    'Retained approval must keep distinct sign-off owners'
  )

export type RetainedReviewers = z.infer<typeof retainedReviewersSchema>

export type RetainedSubjectEvidence = {
  kind: ReviewCaseSubject['kind']
  subject: ReviewCaseSubject
  reviewers: RetainedReviewers
}

/** Retained approvals that still match the stored, unchanged subject. */
export function retainedSubjectEvidence(
  subjects: ReviewCaseSubject[],
  rows: RetainedApproval[]
): RetainedSubjectEvidence[] {
  return rows.flatMap((row) => {
    const reviewers = retainedReviewersSchema.safeParse(row.reviewers)
    if (!reviewers.success) return []
    const subject = subjects.find(
      (item) =>
        item.id === row.subjectId &&
        item.kind === row.subjectKind &&
        item.cycle === row.cycle
    )
    if (
      !subject ||
      subject.status !== 'APPROVED' ||
      subject.revision !== row.subjectRevision ||
      subject.contentHash !== row.contentHash ||
      canonicalRequestHash(subject.snapshotData) !== subject.contentHash
    )
      return []
    return [{ kind: row.subjectKind, subject, reviewers: reviewers.data }]
  })
}
