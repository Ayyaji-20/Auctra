import type { Client } from '@elastic/elasticsearch'
import { deleteDocumentIfExists, indexDocument } from '../../../../infra/search'
import { reviewCaseSearchIndexName } from './reviewCaseSearchIndex'
import type { ReviewCaseSearchDocument } from './reviewCaseSearchDocument'

export async function upsertReviewCaseDocument(
  client: Client,
  document: ReviewCaseSearchDocument
): Promise<void> {
  await indexDocument(
    client,
    reviewCaseSearchIndexName(),
    document.reviewCaseId,
    document
  )
}

export async function deleteReviewCaseDocument(
  client: Client,
  reviewCaseId: string
): Promise<void> {
  await deleteDocumentIfExists(
    client,
    reviewCaseSearchIndexName(),
    reviewCaseId
  )
}
