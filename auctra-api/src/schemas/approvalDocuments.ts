import { z } from 'zod'
import { sha256HexSchema } from '../modules/ingestion/contracts/v1/common'
import type { PersistableDocumentMetadata } from '../modules/ingestion/contracts/v1/document'

export const approvalDocumentDecisionSchema = z
  .object({
    checksumSha256: sha256HexSchema,
    isPublic: z.boolean()
  })
  .strict()

export const approvalDocumentDecisionsSchema = z
  .array(approvalDocumentDecisionSchema)
  .max(50)
  .optional()

export type ApprovalDocumentDecision = z.infer<
  typeof approvalDocumentDecisionSchema
>

export type ApprovalDocumentPreviewOut = {
  sourceReferences?: PersistableDocumentMetadata['sourceReferences']
  checksumSha256: string
  documentType: string
  originalFilename: string
  mimeType: string
  byteSize: string
  defaultIsPublic: boolean
  sourceOrigin: 'SCRAPED' | 'ADMIN'
  sourceLabel: string
  url: string | null
}
