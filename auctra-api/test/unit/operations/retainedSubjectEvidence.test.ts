import type { RetainedApproval } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { retainedSubjectEvidence } from '../../../src/modules/operations/reviewCases/approval/retainedSubjectEvidence'
import { workspaceSubjects } from '../../helpers/approvalWorkspace'

function fixture() {
  const subject = {
    ...workspaceSubjects()[0]!,
    id: randomUUID(),
    status: 'APPROVED' as const
  }
  const reviewers = [
    {
      groupId: randomUUID(),
      level: 1,
      actorUserId: randomUUID(),
      decidedAt: new Date().toISOString(),
      sourceStepId: randomUUID()
    }
  ]
  const row: RetainedApproval = {
    id: randomUUID(),
    reviewCaseId: subject.reviewCaseId,
    cycle: subject.cycle,
    subjectKind: subject.kind,
    subjectId: subject.id,
    subjectRevision: subject.revision,
    contentHash: subject.contentHash,
    sourceReviewCaseId: randomUUID(),
    sourceCycle: 1,
    sourceSubjectId: randomUUID(),
    sourceSubjectRevision: 1,
    reviewers,
    createdAt: new Date()
  }
  return { subject, row, reviewers }
}
describe('retained subject evidence', () => {
  it('recognizes exact unchanged approved content with original reviewer attribution', () => {
    const { subject, row, reviewers } = fixture()
    expect(retainedSubjectEvidence([subject], [row])).toEqual([
      { kind: subject.kind, subject, reviewers }
    ])
  })
  it.each([
    'cycle',
    'revision',
    'hash',
    'id',
    'reviewer',
    'duplicateOwner',
    'noReviewers'
  ] as const)('rejects mismatched or malformed %s evidence', (field) => {
    const { subject, row, reviewers } = fixture()
    if (field === 'cycle') row.cycle++
    if (field === 'revision') row.subjectRevision++
    if (field === 'hash') row.contentHash = 'a'.repeat(64)
    if (field === 'id') row.subjectId = randomUUID()
    if (field === 'reviewer')
      row.reviewers = [{ ...reviewers[0]!, actorUserId: 'invalid' }]
    if (field === 'duplicateOwner')
      row.reviewers = [reviewers[0]!, reviewers[0]!]
    if (field === 'noReviewers') row.reviewers = []
    expect(retainedSubjectEvidence([subject], [row])).toEqual([])
  })
  it('does not retain an edited, returned or rejected subject', () => {
    const { subject, row } = fixture()
    for (const status of ['PENDING', 'CHANGES_REQUESTED', 'REJECTED'] as const)
      expect(retainedSubjectEvidence([{ ...subject, status }], [row])).toEqual(
        []
      )
    expect(
      retainedSubjectEvidence(
        [{ ...subject, snapshotData: { data: null } }],
        [row]
      )
    ).toEqual([])
  })
})
