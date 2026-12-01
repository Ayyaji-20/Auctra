import type { Prisma } from '@prisma/client'
import type { EffectiveRecord } from '../../../../schemas/effectiveRecord'
import { findDeletedChecksums } from '../../../../dao/ingestionAssetUpload.dao'
import type { LoadedReviewCase } from '../reviewCaseQuery.service'
import { selectQueuedPrimaryCandidate } from '../reviewCaseRules'
import {
  approvalPreviewSource,
  persistableDocumentsFromUnknown
} from './approvalDocuments'
import { groupApprovalWorkspaceDocuments } from './approvalWorkspaceDocuments'
import { reviewSubjectSnapshot } from './approvalWorkspace'

export async function currentReviewSubjectSnapshots(
  tx: Prisma.TransactionClient,
  reviewCase: LoadedReviewCase,
  draft: EffectiveRecord
) {
  const primary = selectQueuedPrimaryCandidate(reviewCase.candidates)
  const documents = persistableDocumentsFromUnknown(
    approvalPreviewSource(primary.normalizedData, primary.rawData)
  )
  const deleted = await findDeletedChecksums(
    tx,
    primary.recordKey,
    documents.map((item) => item.checksumSha256)
  )
  const grouped = groupApprovalWorkspaceDocuments(
    documents.filter(
      (item) => !item.hidden && !deleted.has(item.checksumSha256)
    ),
    draft.auction?.sourceAuctionId
  )
  return {
    property: reviewSubjectSnapshot(draft.property, [
      ...grouped.property,
      ...grouped.unassigned
    ]),
    auction: reviewSubjectSnapshot(draft.auction, grouped.auction)
  }
}
