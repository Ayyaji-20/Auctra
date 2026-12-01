import { z } from 'zod'
import { isPlainObject } from '../shared/objects'

export const publicationUnpublishReasonCodeSchema = z.enum([
  'OPERATOR_DECISION',
  'WITHDRAWN',
  'DATA_ISSUE',
  'OTHER'
])

const publicationVersionSchema = z.number().int().positive()

function uppercaseKnownEnumFields(value: unknown): unknown {
  if (!isPlainObject(value)) {
    return value
  }

  const next = { ...value }
  if (typeof next.action === 'string') {
    next.action = next.action.toUpperCase()
  }
  if (typeof next.reasonCode === 'string') {
    next.reasonCode = next.reasonCode.toUpperCase()
  }
  return next
}

export const archivePropertyBodySchema = z
  .object({
    version: z.number().int().positive(),
    reason: z.string().min(1).max(2000)
  })
  .strict()

export const publicationActionBodySchema = z.preprocess(
  uppercaseKnownEnumFields,
  z.discriminatedUnion('action', [
    z
      .object({
        action: z.literal('PUBLISH'),
        version: publicationVersionSchema,
        reviewCase: z
          .object({ id: z.string().uuid(), version: publicationVersionSchema })
          .strict()
          .optional()
      })
      .strict(),
    z
      .object({
        action: z.literal('UNPUBLISH'),
        version: publicationVersionSchema,
        reasonCode: publicationUnpublishReasonCodeSchema,
        reasonNote: z.string().max(500).optional()
      })
      .strict(),
    z
      .object({
        action: z.literal('SEND_BACK_UPDATE'),
        version: publicationVersionSchema,
        note: z.string().trim().min(1).max(500)
      })
      .strict()
  ])
)
