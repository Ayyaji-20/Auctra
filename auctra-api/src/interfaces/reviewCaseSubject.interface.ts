import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import type { storedReviewSubjectSchema } from '../schemas/reviewCaseApprovalState'

type StoredReviewSubject = z.infer<typeof storedReviewSubjectSchema>

export type ReviewCaseSubjectKind = StoredReviewSubject['kind']
export type ReviewCaseSubjectStatus = StoredReviewSubject['status']

// Scoped review evidence stored on the existing review case, not in another table.
export type ReviewCaseSubject = Omit<StoredReviewSubject, 'snapshotData'> & {
  snapshotData: Prisma.JsonValue
}
