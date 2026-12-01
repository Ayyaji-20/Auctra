import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'

import type { ReviewCaseDetailOut } from '../../../../interfaces/reviewCase.interface'
import type { EffectiveRecord } from '../../../../schemas/effectiveRecord'
import { canonicalRequestHash } from '../../../../shared/canonicalHash'
import { isPlainObject } from '../../../../shared/objects'

export function terminalReviewContent(
  detail: ReviewCaseDetailOut,
  subjects: ReviewCaseSubject[]
): ReviewCaseDetailOut {
  const status = detail.reviewCase.status
  if (status !== 'APPROVED' && status !== 'REJECTED') return detail
  const data = (kind: 'PROPERTY' | 'AUCTION') => {
    const subject = subjects.find(
      (item) =>
        item.kind === kind &&
        item.status === status &&
        item.reviewCaseId === detail.reviewCase.id &&
        item.cycle === detail.approval.cycle
    )
    if (
      !subject ||
      canonicalRequestHash(subject.snapshotData) !== subject.contentHash ||
      !isPlainObject(subject.snapshotData) ||
      !isPlainObject(subject.snapshotData.data)
    )
      return null
    return subject.snapshotData.data
  }
  const property = data('PROPERTY')
  const auction = data('AUCTION')
  if (!property || !auction) return detail
  return {
    ...detail,
    mergedDraft: {
      ...detail.mergedDraft,
      property: property as EffectiveRecord['property'],
      auction: auction as EffectiveRecord['auction']
    },
    conflicts: [],
    union: { ...detail.union, conflicts: [] }
  }
}
