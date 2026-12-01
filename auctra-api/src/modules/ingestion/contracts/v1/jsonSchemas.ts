import { z } from 'zod'
import {
  batchRequestSchema,
  batchResponseDataSchema,
  completeIngestionAssetUploadRequestSchema,
  completeRunRequestSchema,
  failRunRequestSchema,
  ingestionAssetCompleteResponseSchema,
  ingestionAssetLookupResponseSchema,
  ingestionAssetUploadUrlResponseSchema,
  ingestionDocumentMetadataSchema,
  ingestionRecordSchema,
  lookupIngestionAssetsRequestSchema,
  mintIngestionAssetUploadUrlRequestSchema,
  runStartRequestSchema,
  runStartResponseDataSchema
} from './index'

/**
 * The JSON Schemas published to the scraper repo under contracts/ingestion/v1/schemas.
 * Written by `npm run contracts:schemas`; a unit test fails if the committed files drift.
 */
export const CONTRACT_JSON_SCHEMAS: ReadonlyArray<{
  file: string
  schema: z.ZodType
}> = [
  { file: 'record.json', schema: ingestionRecordSchema },
  { file: 'document-metadata.json', schema: ingestionDocumentMetadataSchema },
  { file: 'run-start.request.json', schema: runStartRequestSchema },
  { file: 'run-start.response.json', schema: runStartResponseDataSchema },
  { file: 'batch.request.json', schema: batchRequestSchema },
  { file: 'batch.response.json', schema: batchResponseDataSchema },
  { file: 'complete.request.json', schema: completeRunRequestSchema },
  { file: 'fail.request.json', schema: failRunRequestSchema },
  {
    file: 'asset-upload-url.request.json',
    schema: mintIngestionAssetUploadUrlRequestSchema
  },
  {
    file: 'asset-upload-url.response.json',
    schema: ingestionAssetUploadUrlResponseSchema
  },
  {
    file: 'asset-complete.request.json',
    schema: completeIngestionAssetUploadRequestSchema
  },
  {
    file: 'asset-complete.response.json',
    schema: ingestionAssetCompleteResponseSchema
  },
  {
    file: 'asset-lookup.request.json',
    schema: lookupIngestionAssetsRequestSchema
  },
  {
    file: 'asset-lookup.response.json',
    schema: ingestionAssetLookupResponseSchema
  }
]

export function toContractJsonSchema(schema: z.ZodType) {
  return z.toJSONSchema(schema, { target: 'draft-2020-12' })
}
