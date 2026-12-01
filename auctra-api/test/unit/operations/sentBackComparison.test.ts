import { describe, expect, it } from 'vitest'
import { sentBackComparisonSubjects } from '../../../src/modules/operations/reviewCases/approval/sentBackComparison'
import { canonicalRequestHash } from '../../../src/shared/canonicalHash'
import { workspaceSubjects } from '../../helpers/approvalWorkspace'

function comparison() {
  const original = workspaceSubjects()[0]!
  const changed = {
    ...original,
    snapshotData: { data: { title: 'Corrected' }, documentChecksums: [] },
    contentHash: canonicalRequestHash({
      data: { title: 'Corrected' },
      documentChecksums: []
    })
  }
  const event = {
    action: 'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED',
    afterData: { cycle: original.cycle },
    beforeData: {
      subjects: {
        property: {
          id: original.id,
          revision: original.revision,
          contentHash: original.contentHash
        }
      }
    }
  }
  return { original, changed, event }
}

describe('sent-back comparison evidence', () => {
  it('uses the captured sent-back snapshot after the steward edits the old cycle', () => {
    const { original, changed, event } = comparison()
    const recorded = {
      ...event,
      beforeData: { ...event.beforeData, subjectSnapshots: [original] }
    }
    const result = sentBackComparisonSubjects([changed], [recorded])
    expect(result[0]?.snapshotData).toEqual(original.snapshotData)
    expect(result[0]?.contentHash).toBe(original.contentHash)
  })
  it('recovers older baselines only from a matching audited hash', () => {
    const { original, changed, event } = comparison()
    const edit = {
      action: 'REVIEW_CASE_DRAFT_UPDATED',
      afterData: {},
      beforeData: {
        subjectId: original.id,
        contentHash: original.contentHash,
        snapshotData: original.snapshotData
      }
    }
    expect(
      sentBackComparisonSubjects([changed], [event, edit])[0]?.snapshotData
    ).toEqual(original.snapshotData)
    expect(
      sentBackComparisonSubjects(
        [changed],
        [
          event,
          {
            ...edit,
            beforeData: {
              ...edit.beforeData,
              snapshotData: changed.snapshotData
            }
          }
        ]
      )
    ).toEqual([])
  })
  it('does not use the corrected snapshot as the baseline when history is missing', () => {
    const { changed, event } = comparison()
    expect(sentBackComparisonSubjects([changed], [event])).toEqual([])
  })
})
