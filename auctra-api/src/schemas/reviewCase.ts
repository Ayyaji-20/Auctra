import { z } from 'zod'
import { approvalDocumentDecisionsSchema } from './approvalDocuments'
import { paginationQuerySchema } from './shared'

export const reviewCaseStatusSchema = z.enum([
  'OPEN',
  'APPROVED',
  'REJECTED',
  'SUPERSEDED'
])

export const reviewCaseTypeSchema = z.enum([
  'CREATE',
  'UPDATE',
  'REACTIVATION',
  'CROSS_SOURCE_ENRICHMENT'
])

export const listReviewCasesQuerySchema = paginationQuerySchema.extend({
  status: reviewCaseStatusSchema.optional(),
  caseType: reviewCaseTypeSchema.optional(),
  sourceId: z.string().uuid().optional(),
  inbox: z.enum(['approval']).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  bankName: z.string().trim().min(1).max(200).optional(),
  city: z.string().trim().min(1).max(120).optional(),
  propertyType: z.string().trim().min(1).max(80).optional(),
  hasBlockingIssues: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true')),
  hasWarnings: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true')),
  hasPossibleDuplicate: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true')),
  auctionWithinDays: z.coerce.number().int().min(1).max(365).optional(),
  view: z.enum(['my-drafts', 'submitted-for-approval']).optional(),
  savedBy: z.enum(['me']).optional(),
  includeFacets: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
  sort: z.enum(['openedAt', 'auctionStartsAt']).optional(),
  primaryCandidateStatus: z
    .enum(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED'])
    .optional(),
  hasCanonicalProperty: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true')),
  hasRequestedChanges: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true')),
  hasApprovalSteps: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true'))
})

const fieldSelectionValueSchema: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(fieldSelectionValueSchema),
    z.record(z.string(), fieldSelectionValueSchema)
  ])
)

const reservedPathSegments = new Set(['__proto__', 'constructor', 'prototype'])
const fieldPathSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(
    /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/,
    'Field path must use dotted alphanumeric segments'
  )
  .refine(
    (path) =>
      path.split('.').every((segment) => !reservedPathSegments.has(segment)),
    'Field path contains a reserved segment'
  )

export const reviewCaseDraftBodySchema = z
  .object({
    version: z.number().int().positive(),
    fieldSelections: z.record(fieldPathSchema, fieldSelectionValueSchema)
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const [path, selection] of Object.entries(value.fieldSelections)) {
      if (
        typeof selection !== 'object' ||
        selection === null ||
        Array.isArray(selection) ||
        !('__choice' in selection)
      ) {
        continue
      }

      const choice = selection as { __choice?: unknown; sourceId?: unknown }
      const keys = Object.keys(selection)
      const sourceChoice =
        choice.__choice === 'source' &&
        keys.length === 2 &&
        keys.includes('sourceId') &&
        z.string().uuid().safeParse(choice.sourceId).success
      const simpleChoice =
        keys.length === 1 &&
        (choice.__choice === 'catalogue' ||
          choice.__choice === 'incoming' ||
          choice.__choice === 'ignore')
      if (!sourceChoice && !simpleChoice) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fieldSelections', path],
          message: 'Field choice must be catalogue, incoming, ignore, or source'
        })
      }
    }
  })

export const reviewCaseMergeBodySchema = z
  .object({
    version: z.number().int().positive(),
    sourceReviewCaseId: z.string().uuid()
  })
  .strict()

export const reviewCaseDecisionReasonCodeSchema = z.enum([
  'DATA_REVIEWED',
  'DUPLICATE_REJECTED',
  'INVALID_DATA',
  'OPERATOR_DECISION',
  'OTHER'
])

const reviewCaseDecisionBaseSchema = {
  version: z.number().int().positive(),
  reasonCode: reviewCaseDecisionReasonCodeSchema.optional(),
  groupId: z.string().uuid().optional()
}

export const reviewCaseRejectDecisionSchema = z
  .object({
    ...reviewCaseDecisionBaseSchema,
    decision: z.literal('REJECT'),
    reasonNote: z.string().trim().min(1).max(500)
  })
  .strict()

export const reviewCaseRequestChangesDecisionSchema = z
  .object({
    ...reviewCaseDecisionBaseSchema,
    decision: z.literal('REQUEST_CHANGES'),
    reasonNote: z.string().trim().min(1).max(500)
  })
  .strict()

export const reviewCaseApproveDecisionSchema = z
  .object({
    ...reviewCaseDecisionBaseSchema,
    decision: z.literal('APPROVE'),
    reasonNote: z.string().max(500).optional(),
    propertyId: z.string().uuid().optional(),
    documents: approvalDocumentDecisionsSchema
  })
  .strict()

export const reviewCaseDecisionBodySchema = z.discriminatedUnion('decision', [
  reviewCaseRejectDecisionSchema,
  reviewCaseRequestChangesDecisionSchema,
  reviewCaseApproveDecisionSchema
])

export const reviewCaseSubmitBodySchema = z
  .object({
    version: z.number().int().positive(),
    reasonNote: z.string().max(500).optional()
  })
  .strict()

export type ListReviewCasesQuery = z.infer<typeof listReviewCasesQuerySchema>
export type ReviewCaseDecisionBody = z.infer<
  typeof reviewCaseDecisionBodySchema
>
export type ReviewCaseDraftBody = z.infer<typeof reviewCaseDraftBodySchema>
export type ReviewCaseMergeBody = z.infer<typeof reviewCaseMergeBodySchema>
export type ReviewCaseSubmitBody = z.infer<typeof reviewCaseSubmitBodySchema>
