import { z } from 'zod'
import {
  reviewedSubjectSchema,
  reviewCasePairContextSchema
} from './reviewCasePairApproval'

const previousSubject = z.union([
  reviewedSubjectSchema,
  z.object({ id: z.null(), revision: z.null(), contentHash: z.null() }).strict()
])

export const reviewCasePairSubmitSchema = z
  .object({
    version: z.number().int().positive(),
    cycle: z.number().int().nonnegative(),
    candidateVersions: reviewCasePairContextSchema.shape.candidateVersions,
    subjects: z
      .object({ property: previousSubject, auction: previousSubject })
      .strict(),
    reasonNote: z.string().trim().max(500).optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      new Set(value.candidateVersions.map((item) => item.candidateId)).size !==
      value.candidateVersions.length
    )
      ctx.addIssue({
        code: 'custom',
        path: ['candidateVersions'],
        message: 'Candidate IDs must be unique'
      })
    if (
      value.subjects.property.id &&
      value.subjects.property.id === value.subjects.auction.id
    )
      ctx.addIssue({
        code: 'custom',
        path: ['subjects'],
        message: 'Property and auction must be distinct subjects'
      })
  })

export type ReviewCasePairSubmitBody = z.infer<
  typeof reviewCasePairSubmitSchema
>
