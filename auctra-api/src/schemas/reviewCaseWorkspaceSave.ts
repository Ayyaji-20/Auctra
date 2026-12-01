import { z } from 'zod'
import {
  candidateCorrectionPatchSchema,
  candidateCorrectionReasonCodeSchema
} from './candidateCorrection'

export const reviewCaseWorkspaceSaveSchema = z
  .object({
    version: z.number().int().positive(),
    cycle: z.number().int().nonnegative(),
    candidateId: z.string().uuid(),
    candidateVersion: z.number().int().positive(),
    subjectKind: z.enum(['PROPERTY', 'AUCTION']),
    subjectId: z.string().uuid().nullable(),
    subjectRevision: z.number().int().positive().nullable(),
    corrections: candidateCorrectionPatchSchema,
    reasonCode: candidateCorrectionReasonCodeSchema,
    reasonNote: z.string().trim().max(500).optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.subjectId === null) !== (value.subjectRevision === null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['subjectRevision'],
        message: 'Subject ID and revision must both be supplied or both be null'
      })
    }
    const key = value.subjectKind === 'PROPERTY' ? 'property' : 'auction'
    if (
      !value.corrections[key] ||
      Object.keys(value.corrections).some((field) => field !== key)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['corrections'],
        message: 'Save corrections for the selected subject only'
      })
    }
  })

export type ReviewCaseWorkspaceSaveBody = z.infer<
  typeof reviewCaseWorkspaceSaveSchema
>
