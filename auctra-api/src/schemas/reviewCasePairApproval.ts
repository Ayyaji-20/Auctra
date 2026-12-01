import { z } from 'zod'
import { reviewCaseDecisionReasonCodeSchema } from './reviewCase'

export const reviewedSubjectSchema = z
  .object({
    id: z.string().uuid(),
    revision: z.number().int().positive(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/)
  })
  .strict()

export const reviewCasePairContextSchema = z
  .object({
    version: z.number().int().positive(),
    cycle: z.number().int().positive(),
    candidateVersions: z
      .array(
        z
          .object({
            candidateId: z.string().uuid(),
            version: z.number().int().positive()
          })
          .strict()
      )
      .min(1)
      .max(100),
    subjects: z
      .object({
        property: reviewedSubjectSchema,
        auction: reviewedSubjectSchema
      })
      .strict(),
    groupId: z.string().uuid().optional(),
    reasonCode: reviewCaseDecisionReasonCodeSchema.optional(),
    reasonNote: z.string().trim().max(500).optional()
  })
  .strict()

export function validateReviewCasePairContext(
  value: z.infer<typeof reviewCasePairContextSchema>,
  ctx: z.RefinementCtx
) {
  if (
    new Set(value.candidateVersions.map((item) => item.candidateId)).size !==
    value.candidateVersions.length
  )
    ctx.addIssue({
      code: 'custom',
      path: ['candidateVersions'],
      message: 'Candidate IDs must be unique'
    })
  if (value.subjects.property.id === value.subjects.auction.id)
    ctx.addIssue({
      code: 'custom',
      path: ['subjects'],
      message: 'Property and auction must be distinct subjects'
    })
}

export const reviewCasePairApprovalSchema =
  reviewCasePairContextSchema.superRefine(validateReviewCasePairContext)

export type ReviewCasePairApprovalBody = z.infer<
  typeof reviewCasePairApprovalSchema
>
