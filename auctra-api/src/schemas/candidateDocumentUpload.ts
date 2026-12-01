import { z } from 'zod'
import { sha256HexSchema } from '../modules/ingestion/contracts/v1/common'

export const candidateDocumentUploadUrlBodySchema = z
  .object({
    version: z.number().int().positive(),
    assetKind: z.enum(['DOCUMENT', 'PHOTO']),
    originalFilename: z.string().min(1).max(500),
    mimeType: z.string().min(1).max(120),
    byteSize: z.number().int().positive(),
    checksumSha256: sha256HexSchema
  })
  .strict()

export const candidateDocumentCompleteBodySchema = z
  .object({
    version: z.number().int().positive(),
    assetId: z.string().uuid(),
    checksumSha256: sha256HexSchema.optional(),
    byteSize: z.number().int().positive().optional()
  })
  .strict()

export type CandidateDocumentUploadUrlBody = z.infer<
  typeof candidateDocumentUploadUrlBodySchema
>

export type CandidateDocumentCompleteBody = z.infer<
  typeof candidateDocumentCompleteBodySchema
>
