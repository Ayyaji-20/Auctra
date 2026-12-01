import { z } from 'zod'
import { sha256HexSchema } from '../modules/ingestion/contracts/v1/common'

export const candidateDocumentVisibilityBodySchema = z
  .object({
    version: z.number().int().positive(),
    isDeleted: z.boolean()
  })
  .strict()

export const candidateDocumentParamsSchema = z.object({
  id: z.string().uuid(),
  checksumSha256: sha256HexSchema
})
