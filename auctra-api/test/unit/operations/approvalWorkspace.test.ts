import { describe, expect, it } from 'vitest'
import {
  buildApprovalWorkspace,
  reviewSubjectSnapshot,
  type ApprovalWorkspaceActor
} from '../../../src/modules/operations/reviewCases/approval/approvalWorkspace'
import {
  workspaceDetail,
  workspaceStep,
  workspaceSubjects
} from '../../helpers/approvalWorkspace'

const actor: ApprovalWorkspaceActor = {
  canReview: false,
  canApprove: true,
  isSuperAdmin: false,
  groupIds: ['legal']
}

describe('shared approval workspace', () => {
  it('exposes legacy subjects as unknown without inferring approvals', () => {
    const detail = workspaceDetail()
    detail.approval.items[0]!.status = 'APPROVED'
    const result = buildApprovalWorkspace(detail, [], actor).workspace
    expect(result.subjects.property).toMatchObject({
      id: null,
      status: 'UNKNOWN',
      matchesCurrentDraft: null
    })
    expect(result.subjects.auction.status).toBe('UNKNOWN')
    expect(result.actions.approvePair.blockers).toContain(
      'SUBJECTS_NOT_INITIALIZED'
    )
    expect(result.publication.approvalPrerequisitesMet).toBe(false)
  })

  it('returns both subjects and versions for an eligible current reviewer', () => {
    const detail = workspaceDetail()
    const result = buildApprovalWorkspace(
      detail,
      workspaceSubjects(detail),
      actor
    ).workspace
    expect(result.actions.approvePair).toEqual({ eligible: true, blockers: [] })
    expect(result.actions.edit.eligible).toBe(true)
    expect(result.caseVersion).toBe(3)
    expect(result.candidateVersions).toEqual([
      { candidateId: 'candidate-1', version: 2 }
    ])
    expect(result.signoffs.eligibleGroupIds).toEqual(['legal'])
    expect(result.subjects.auction.matchesCurrentDraft).toBe(true)
  })

  it('does not reuse earlier-cycle or other-case subject evidence', () => {
    const detail = workspaceDetail()
    const subjects = workspaceSubjects(detail)
    subjects[0]!.cycle = 0
    subjects[1]!.reviewCaseId = 'other-case'
    const result = buildApprovalWorkspace(detail, subjects, actor).workspace
    expect(result.subjects.property.status).toBe('UNKNOWN')
    expect(result.subjects.auction.status).toBe('UNKNOWN')
  })

  it('counts only current-cycle sign-offs', () => {
    const detail = workspaceDetail()
    detail.approval.items.push({
      ...workspaceStep('old'),
      cycle: 0,
      status: 'CANCELLED'
    })
    const result = buildApprovalWorkspace(
      detail,
      workspaceSubjects(detail),
      actor
    ).workspace
    expect(result.signoffs.total).toBe(1)
    expect(result.signoffs.current).toHaveLength(1)
    expect(result.actions.approvePair.eligible).toBe(true)
  })

  it('checks the primary queued candidate rather than another pending contribution', () => {
    const detail = workspaceDetail()
    detail.contributions.push({
      ...detail.contributions[0]!,
      candidateId: 'newer',
      status: 'DRAFT',
      observedAt: '2026-10-20T00:00:00Z'
    })
    const result = buildApprovalWorkspace(
      detail,
      workspaceSubjects(detail),
      actor
    ).workspace
    expect(result.actions.approvePair.blockers).toContain('NO_QUEUED_CANDIDATE')
  })

  it.each([
    { ...actor, groupIds: ['unrelated'] },
    { ...actor, canReview: true, canApprove: false }
  ])(
    'does not offer decisions without an eligible approver membership: %j',
    (reviewer) => {
      const detail = workspaceDetail()
      const actions = buildApprovalWorkspace(
        detail,
        workspaceSubjects(detail),
        reviewer
      ).workspace.actions
      expect(actions.approvePair.eligible).toBe(false)
      expect(actions.rejectAuction.eligible).toBe(false)
      expect(actions.edit.eligible).toBe(false)
    }
  )

  it('requires lower-level sign-offs before offering a later-level decision', () => {
    const detail = workspaceDetail()
    detail.approval.items.push(workspaceStep('finance', 2))
    const result = buildApprovalWorkspace(detail, workspaceSubjects(detail), {
      ...actor,
      groupIds: ['finance']
    }).workspace
    expect(result.signoffs.eligibleGroupIds).toEqual([])
    expect(result.actions.approvePair.blockers).toContain(
      'NO_ELIGIBLE_APPROVAL_STEP'
    )
  })

  it('recognizes Superadmin without inventing ordinary group memberships', () => {
    const detail = workspaceDetail()
    const result = buildApprovalWorkspace(detail, workspaceSubjects(detail), {
      ...actor,
      isSuperAdmin: true,
      groupIds: []
    }).workspace
    expect(result.signoffs.eligibleGroupIds).toEqual(['legal'])
    expect(result.actions.approvePair.eligible).toBe(true)
  })

  it('does not approve stale content or a different auction with matching prices', () => {
    const detail = workspaceDetail()
    const subjects = workspaceSubjects(detail)
    detail.mergedDraft.auction!.sourceAuctionId = 'different-auction'
    const result = buildApprovalWorkspace(detail, subjects, actor).workspace
    expect(result.subjects.auction.matchesCurrentDraft).toBe(false)
    expect(result.actions.approvePair.blockers).toContain(
      'SUBJECT_CONTENT_CHANGED'
    )
  })

  it('detects an altered snapshot even when the stored hash matches the draft', () => {
    const detail = workspaceDetail()
    const subjects = workspaceSubjects(detail)
    subjects[0]!.snapshotData = { data: { title: 'Changed' } }
    expect(
      buildApprovalWorkspace(detail, subjects, actor).workspace.actions
        .approvePair.blockers
    ).toContain('SUBJECT_CONTENT_CHANGED')
  })

  it.each(['REJECTED', 'CHANGES_REQUESTED'] as const)(
    'keeps the property pending when the auction is %s',
    (status) => {
      const detail = workspaceDetail()
      const subjects = workspaceSubjects(detail)
      subjects[1]!.status = status
      const result = buildApprovalWorkspace(detail, subjects, actor).workspace
      expect(result.subjects.property.status).toBe('PENDING')
      expect(result.actions.approvePair.blockers).toContain(
        'SUBJECT_NOT_PENDING'
      )
      expect(result.publication.approvalPrerequisitesMet).toBe(false)
    }
  )

  it('explains missing auction data without implying a standalone approval policy', () => {
    const detail = workspaceDetail()
    delete detail.mergedDraft.auction
    const result = buildApprovalWorkspace(
      detail,
      workspaceSubjects(detail),
      actor
    ).workspace
    expect(result.actions.approvePair.blockers).toContain('MISSING_AUCTION')
    expect(result.actions.rejectAuction.eligible).toBe(false)
    expect(result.publication.approvalPrerequisitesMet).toBe(false)
  })

  it('blocks approval for invalid fields but still allows requesting corrections', () => {
    const detail = workspaceDetail()
    delete detail.mergedDraft.property!.address
    const result = buildApprovalWorkspace(
      detail,
      workspaceSubjects(detail),
      actor
    ).workspace
    expect(result.actions.approvePair.blockers).toContain('INVALID_REVIEW_DATA')
    expect(result.dataIssues).toContainEqual({
      path: 'property.address.line1',
      message: 'Address is required to approve'
    })
    expect(result.actions.requestPropertyChanges.eligible).toBe(true)
  })

  it('distinguishes unresolved field conflicts from document differences', () => {
    const detail = workspaceDetail()
    detail.conflicts = [{ path: 'property.title', options: [] }]
    expect(
      buildApprovalWorkspace(detail, workspaceSubjects(detail), actor).workspace
        .actions.approvePair.blockers
    ).toContain('UNRESOLVED_CONFLICTS')
    detail.conflicts = [{ path: 'documents', options: [] }]
    expect(
      buildApprovalWorkspace(detail, workspaceSubjects(detail), actor).workspace
        .actions.approvePair.eligible
    ).toBe(true)
  })

  it('requires nonempty current sign-offs and verified approved subjects for publication prerequisites', () => {
    const detail = workspaceDetail()
    const subjects = workspaceSubjects(detail)
    for (const subject of subjects) subject.status = 'APPROVED'
    detail.approval.items = []
    expect(
      buildApprovalWorkspace(detail, subjects, actor).workspace.publication
        .approvalPrerequisitesMet
    ).toBe(false)
    detail.approval.items = [{ ...workspaceStep(), status: 'APPROVED' }]
    detail.reviewCase.status = 'APPROVED'
    expect(
      buildApprovalWorkspace(detail, subjects, actor).workspace.publication
        .approvalPrerequisitesMet
    ).toBe(false)
    const publication = buildApprovalWorkspace(
      detail,
      subjects,
      actor,
      detail.approval.items.map((step) => step.id)
    ).workspace.publication
    expect(publication).toEqual({
      approvalPrerequisitesMet: true,
      blockers: ['PUBLICATION_CHECK_REQUIRED']
    })
  })

  it('allows steward editing before submission and blocks editing after completion', () => {
    const detail = workspaceDetail()
    detail.approval.approvalInProgress = false
    detail.contributions[0]!.status = 'DRAFT'
    const steward = { ...actor, canReview: true, canApprove: false }
    expect(
      buildApprovalWorkspace(detail, [], steward).workspace.actions.edit
        .eligible
    ).toBe(true)
    detail.reviewCase.status = 'APPROVED'
    expect(
      buildApprovalWorkspace(detail, [], steward).workspace.actions.edit
        .blockers
    ).toContain('CASE_NOT_OPEN')
  })

  it('normalizes snapshot JSON to its persisted representation', () => {
    expect(
      reviewSubjectSnapshot({ title: 'House', description: undefined }, [])
    ).toEqual({ data: { title: 'House' }, documentChecksums: [] })
  })
})
