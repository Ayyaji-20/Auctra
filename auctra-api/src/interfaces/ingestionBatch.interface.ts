import type { BatchResponseData } from './ingestionContracts'

export type SubmitBatchResult = {
  data: BatchResponseData
  statusCode: 200 | 201
}
