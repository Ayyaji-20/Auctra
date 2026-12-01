import { z } from 'zod'
import {
  reviewCasePairContextSchema,
  validateReviewCasePairContext
} from './reviewCasePairApproval'

export const reviewCaseSubjectDecisionSchema = reviewCasePairContextSchema
  .extend({
    subjectKind: z.enum(['PROPERTY', 'AUCTION']),
    decision: z.enum(['REQUEST_CHANGES', 'REJECT']),
    reasonNote: z.string().trim().min(1).max(500)
  })
  .strict()
  .superRefine(validateReviewCasePairContext)

export type ReviewCaseSubjectDecisionBody = z.infer<
  typeof reviewCaseSubjectDecisionSchema
>
