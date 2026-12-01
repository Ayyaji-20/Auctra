import { reviewSubjectsFromState } from '../../src/schemas/reviewCaseApprovalState'
import { subjectStore } from '../helpers/caseApprovalState'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ReviewCaseApprovalWorkspaceOut } from '../../src/interfaces/reviewCaseApprovalWorkspace.interface'
import type { ReviewCaseSubjectDecisionBody } from '../../src/schemas/reviewCaseSubjectDecision'
import * as subjectDao from '../../src/dao/reviewCaseSubject.dao'
import * as auditService from '../../src/modules/audit/audit.service'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { loginAsAdminHeader, loginHeaders } from '../helpers/authSession'
import {
  assignUserToGroup,
  createUserInGroup,
  loginAsGroup
} from '../helpers/rbac'
import {
  createPendingWorkspaceCase,
  initializeWorkspaceSubjects
} from '../helpers/approvalWorkspace'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { submitReviewCaseForApproval } from '../helpers/approvalFlow'
import { findWorkflowReviewCases } from '../../src/dao/catalogueWorkflow.dao'
import { buildWorkflowRecords } from '../../src/modules/operations/catalogue/catalogueWorkflowRecords'

describe('scoped subject decisions', () => {
  let app: TestApp
  let admin: Record<string, string>
  let steward: Record<string, string>
  let publisher: Record<string, string>
  const actors: Record<string, Record<string, string>> = {}
  beforeAll(async () => {
    app = await buildTestApp()
    admin = await loginAsAdminHeader(app)
    steward = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    publisher = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
    for (const groupCode of ['BANK', 'LEGAL', 'FINANCE']) {
      const user = await createUserInGroup(app, { groupCode })
      actors[groupCode] = await loginHeaders(app, user.email!)
    }
  })
  afterAll(async () => {
    await app.close()
  })

  async function get(id: string, auth = admin) {
    return expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/reviewCases/${id}/approval-workspace`,
        headers: auth
      }),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
  }
  async function prepare(initialize = true) {
    const id = await createPendingWorkspaceCase(app, steward)
    if (initialize) await initializeWorkspaceSubjects(app, await get(id))
    return get(id)
  }
  function body(
    detail: ReviewCaseApprovalWorkspaceOut,
    subjectKind: 'PROPERTY' | 'AUCTION' = 'AUCTION',
    decision: 'REJECT' | 'REQUEST_CHANGES' = 'REQUEST_CHANGES'
  ): ReviewCaseSubjectDecisionBody {
    const ref = (kind: 'property' | 'auction') => {
      const subject = detail.workspace.subjects[kind]
      return {
        id: subject.id ?? randomUUID(),
        revision: subject.revision ?? 1,
        contentHash: subject.contentHash ?? 'a'.repeat(64)
      }
    }
    return {
      version: detail.workspace.caseVersion,
      cycle: detail.workspace.cycle,
      candidateVersions: detail.workspace.candidateVersions,
      subjects: { property: ref('property'), auction: ref('auction') },
      groupId: detail.workspace.signoffs.eligibleGroupIds[0],
      subjectKind,
      decision,
      reasonCode: 'INVALID_DATA',
      reasonNote: `Please check ${subjectKind.toLowerCase()} details`
    }
  }
  function decide(
    detail: ReviewCaseApprovalWorkspaceOut,
    payload = body(detail),
    headers = admin
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/subject-decisions`,
      headers,
      payload
    })
  }
  async function state(id: string) {
    const storedCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id },
      include: {
        candidates: { orderBy: { id: 'asc' } },
        approvalSteps: { orderBy: { id: 'asc' } }
      }
    })
    const reviewCase = {
      ...storedCase,
      subjects: reviewSubjectsFromState(storedCase.approvalState, id)
    }
    const ids = [
      id,
      ...reviewCase.candidates.map((item) => item.id),
      ...reviewCase.approvalSteps.map((item) => item.id)
    ]
    return {
      reviewCase,
      audits: await app.prisma.auditEvent.count({
        where: { targetId: { in: ids } }
      }),
      properties: await app.prisma.property.findMany({
        orderBy: { id: 'asc' }
      }),
      auctions: await app.prisma.auction.findMany({ orderBy: { id: 'asc' } })
    }
  }

  it.each([
    ['PROPERTY', 'REQUEST_CHANGES', 'CHANGES_REQUESTED', 'PENDING', 'OPEN'],
    ['AUCTION', 'REQUEST_CHANGES', 'PENDING', 'CHANGES_REQUESTED', 'OPEN'],
    ['PROPERTY', 'REJECT', 'REJECTED', 'REJECTED', 'REJECTED'],
    ['AUCTION', 'REJECT', 'REJECTED', 'REJECTED', 'REJECTED']
  ] as const)(
    '%s %s affects only the agreed subject scope',
    async (kind, decision, propertyStatus, auctionStatus, caseStatus) => {
      const detail = await prepare()
      const before = await state(detail.reviewCase.id)
      const result = expectSuccessEnvelope(
        await decide(detail, body(detail, kind, decision)),
        200
      ).data as ReviewCaseApprovalWorkspaceOut
      expect(result.reviewCase.status).toBe(caseStatus)
      expect(result.workspace.subjects.property.status).toBe(propertyStatus)
      expect(result.workspace.subjects.auction.status).toBe(auctionStatus)
      expect(result.workspace.publication.approvalPrerequisitesMet).toBe(false)
      expect(result.approval.feedback).toMatchObject({
        kind: decision === 'REJECT' ? 'REJECTED' : 'REQUEST_CHANGES',
        subjectKind: kind,
        affectedSubjects:
          decision === 'REJECT' ? ['PROPERTY', 'AUCTION'] : [kind],
        reasonNote: `Please check ${kind.toLowerCase()} details`,
        cycle: detail.workspace.cycle
      })
      const after = await state(detail.reviewCase.id)
      expect(after.properties).toEqual(before.properties)
      expect(after.auctions).toEqual(before.auctions)
      expect(after.reviewCase.version).toBe(before.reviewCase.version + 1)
      expect(after.reviewCase.approvalCycle).toBe(
        before.reviewCase.approvalCycle
      )
      expect(after.reviewCase.fieldSelections).toEqual(
        before.reviewCase.fieldSelections
      )
      expect(after.reviewCase.subjects.map((item) => item.revision)).toEqual(
        before.reviewCase.subjects.map((item) => item.revision)
      )
      for (const candidate of after.reviewCase.candidates) {
        expect(candidate.status).toBe(
          caseStatus === 'REJECTED' ? 'REJECTED' : 'DRAFT'
        )
        expect(candidate.queueDisposition).toBe(
          caseStatus === 'REJECTED' ? 'RESOLVED' : 'QUEUE'
        )
      }
      if (caseStatus === 'OPEN') {
        expect(after.reviewCase.submittedForApprovalAt).toBeNull()
        expect(result.approval.approvalInProgress).toBe(false)
        expect(result.workspace.actions.approvePair.eligible).toBe(false)
        const other = kind === 'PROPERTY' ? 'AUCTION' : 'PROPERTY'
        expect(
          after.reviewCase.subjects.find((item) => item.kind === other)
        ).toEqual(
          before.reviewCase.subjects.find((item) => item.kind === other)
        )
      } else {
        expect(result.mergedDraft.property).toBeDefined()
        expect(result.mergedDraft.auction).toBeDefined()
      }
    }
  )

  it('allows the eligible ordinary approver to return auction details without approving the property', async () => {
    const detail = await prepare()
    const step = await app.prisma.reviewCaseApprovalStep.findFirstOrThrow({
      where: { reviewCaseId: detail.reviewCase.id, status: 'PENDING' },
      include: { group: true }
    })
    const result = expectSuccessEnvelope(
      await decide(
        detail,
        { ...body(detail), groupId: step.groupId },
        actors[step.group.code]!
      ),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
    expect(result.workspace.subjects.property.status).toBe('PENDING')
    expect(result.workspace.signoffs.completed).toBe(0)
    expect(result.approval.feedback?.subjectKind).toBe('AUCTION')
  })

  it.each(['PROPERTY', 'AUCTION'] as const)(
    'lets the steward save returned %s corrections without resubmitting or approving',
    async (kind) => {
      let detail = await prepare()
      expectSuccessEnvelope(await decide(detail, body(detail, kind)), 200)
      detail = await get(detail.reviewCase.id, steward)
      const candidate = detail.workspace.candidateVersions[0]!
      const subject =
        detail.workspace.subjects[kind === 'PROPERTY' ? 'property' : 'auction']
      const other =
        detail.workspace.subjects[kind === 'PROPERTY' ? 'auction' : 'property']
      expect(
        detail.workspace.actions[
          kind === 'PROPERTY' ? 'editProperty' : 'editAuction'
        ].eligible
      ).toBe(true)
      const result = expectSuccessEnvelope(
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/draft`,
          headers: steward,
          payload: {
            version: detail.workspace.caseVersion,
            cycle: detail.workspace.cycle,
            candidateId: candidate.candidateId,
            candidateVersion: candidate.version,
            subjectKind: kind,
            subjectId: subject.id,
            subjectRevision: subject.revision,
            reasonCode: 'DATA_FIX',
            corrections:
              kind === 'PROPERTY'
                ? { property: { title: 'Corrected property' } }
                : { auction: { bankBranch: 'Corrected branch' } }
          }
        }),
        200
      ).data as ReviewCaseApprovalWorkspaceOut
      expect(
        result.workspace.subjects[kind === 'PROPERTY' ? 'property' : 'auction']
      ).toMatchObject({
        status: 'CHANGES_REQUESTED',
        revision: subject.revision! + 1,
        matchesCurrentDraft: true
      })
      expect(
        result.workspace.subjects[kind === 'PROPERTY' ? 'auction' : 'property']
      ).toEqual(other)
      expect(result.approval.approvalInProgress).toBe(false)
      expect(result.workspace.cycle).toBe(detail.workspace.cycle)
    }
  )

  it('keeps one message per sent-back subject and names Super Admin', async () => {
    let detail = await prepare()
    const first = expectSuccessEnvelope(
      await decide(detail, body(detail, 'PROPERTY')),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
    expect(first.approval.returnedSubjects).toEqual(['PROPERTY'])
    expect(first.approval.feedbackItems).toHaveLength(1)

    detail = await get(detail.reviewCase.id)
    const second = expectSuccessEnvelope(
      await decide(detail, body(detail, 'AUCTION')),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
    expect(second.approval.returnedSubjects).toEqual(['PROPERTY', 'AUCTION'])
    expect(
      second.approval.feedbackItems.map((item) => item.subjectKind).sort()
    ).toEqual(['AUCTION', 'PROPERTY'])
    for (const item of second.approval.feedbackItems) {
      expect(item.groupName).toBe('Super Admin')
      expect(item.reasonNote).toBe(
        `Please check ${item.subjectKind!.toLowerCase()} details`
      )
    }
  })

  it('names the group the approver decided for, even after they later join Super Admin', async () => {
    const detail = await prepare()
    const step = await app.prisma.reviewCaseApprovalStep.findFirstOrThrow({
      where: { reviewCaseId: detail.reviewCase.id, status: 'PENDING' },
      include: { group: true }
    })
    const approver = await createUserInGroup(app, {
      groupCode: step.group.code
    })
    expectSuccessEnvelope(
      await decide(
        detail,
        { ...body(detail), groupId: step.groupId },
        await loginHeaders(app, approver.email!)
      ),
      200
    )
    await assignUserToGroup(app.prisma, approver.id, 'SUPER_ADMIN')
    try {
      const [item] = (await get(detail.reviewCase.id)).approval.feedbackItems
      expect(item?.groupName).toBe(step.group.name)
    } finally {
      await app.prisma.userGroupMember.deleteMany({
        where: { userId: approver.id, group: { code: 'SUPER_ADMIN' } }
      })
    }
  })

  it.each(['PROPERTY', 'AUCTION'] as const)(
    'lets an approver edit the sibling when %s was returned',
    async (returnedKind) => {
      let detail = await prepare()
      detail = expectSuccessEnvelope(
        await decide(detail, body(detail, returnedKind)),
        200
      ).data as ReviewCaseApprovalWorkspaceOut
      const key = returnedKind === 'PROPERTY' ? 'auction' : 'property'
      const returnedKey = returnedKind === 'PROPERTY' ? 'property' : 'auction'
      const originalReturned = detail.workspace.subjects[returnedKey]
      for (const headers of [admin, actors.BANK!]) {
        detail = await get(detail.reviewCase.id, headers)
        expect(
          detail.workspace.actions[
            key === 'property' ? 'editProperty' : 'editAuction'
          ].eligible
        ).toBe(true)
        expect(detail.workspace.actions.approvePair.eligible).toBe(false)
        const subject = detail.workspace.subjects[key]
        const candidate = detail.workspace.candidateVersions[0]!
        const result = expectSuccessEnvelope(
          await app.inject({
            method: 'PATCH',
            url:
              '/api/v1/operations/reviewCases/' +
              detail.reviewCase.id +
              '/approval-workspace/draft',
            headers,
            payload: {
              version: detail.workspace.caseVersion,
              cycle: detail.workspace.cycle,
              candidateId: candidate.candidateId,
              candidateVersion: candidate.version,
              subjectKind: key === 'property' ? 'PROPERTY' : 'AUCTION',
              subjectId: subject.id,
              subjectRevision: subject.revision,
              reasonCode: 'DATA_FIX',
              corrections:
                key === 'property'
                  ? {
                      property: {
                        title:
                          headers === admin
                            ? 'Admin correction'
                            : 'Bank correction'
                      }
                    }
                  : {
                      auction: {
                        bankBranch:
                          headers === admin ? 'Admin branch' : 'Bank branch'
                      }
                    }
            }
          }),
          200
        ).data as ReviewCaseApprovalWorkspaceOut
        expect(result.workspace.subjects[key].revision).toBe(
          subject.revision! + 1
        )
        expect(result.workspace.subjects[returnedKey]).toEqual(originalReturned)
        expect(result.workspace.actions.approvePair.eligible).toBe(false)
        expect(result.approval.approvalInProgress).toBe(false)
      }
    }
  )

  it('does not let the steward edit a subject that was not sent back', async () => {
    let detail = await prepare()
    expectSuccessEnvelope(await decide(detail, body(detail, 'PROPERTY')), 200)
    detail = await get(detail.reviewCase.id, steward)
    expect(detail.approval.returnedSubjects).toEqual(['PROPERTY'])
    expect(detail.workspace.actions.editAuction.eligible).toBe(false)
    const candidate = detail.workspace.candidateVersions[0]!
    const auction = detail.workspace.subjects.auction
    expectErrorEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/draft`,
        headers: steward,
        payload: {
          version: detail.workspace.caseVersion,
          cycle: detail.workspace.cycle,
          candidateId: candidate.candidateId,
          candidateVersion: candidate.version,
          subjectKind: 'AUCTION',
          subjectId: auction.id,
          subjectRevision: auction.revision,
          reasonCode: 'DATA_FIX',
          corrections: { auction: { bankBranch: 'Not allowed' } }
        }
      }),
      409,
      'REVIEW_CASE_SUBJECT_NOT_RETURNED'
    )
  })

  async function rejectedDots(
    rejecter: 'SUPER_ADMIN' | 'GROUP_MEMBER'
  ): Promise<string[]> {
    const detail = await prepare()
    if (rejecter === 'SUPER_ADMIN') {
      expectSuccessEnvelope(
        await decide(detail, body(detail, 'PROPERTY', 'REJECT')),
        200
      )
    } else {
      const step = await app.prisma.reviewCaseApprovalStep.findFirstOrThrow({
        where: { reviewCaseId: detail.reviewCase.id, status: 'PENDING' },
        include: { group: true }
      })
      expectSuccessEnvelope(
        await decide(
          detail,
          { ...body(detail, 'PROPERTY', 'REJECT'), groupId: step.groupId },
          actors[step.group.code]!
        ),
        200
      )
    }
    const all: string[][] = []
    for (const section of ['properties', 'auctions']) {
      const list = expectSuccessEnvelope(
        await app.inject({
          method: 'GET',
          url: `/api/v1/operations/${section}/workflow?desk=rejected`,
          headers: admin
        }),
        200
      ).data as {
        items: Array<{
          reviewCaseId: string | null
          approvalSteps: string[]
          approvalTotal: number
        }>
      }
      const row = list.items.find(
        (item) => item.reviewCaseId === detail.reviewCase.id
      )
      expect(row).toBeDefined()
      expect(row!.approvalSteps).toHaveLength(row!.approvalTotal)
      all.push(row!.approvalSteps)
    }
    expect(all[0]).toEqual(all[1])
    return all[0]!
  }

  it('marks every dot red when a Super Admin rejects', async () => {
    const dots = await rejectedDots('SUPER_ADMIN')
    expect(dots.length).toBeGreaterThan(1)
    expect(dots.every((dot) => dot === 'REJECTED')).toBe(true)
  })

  it('marks only the rejecting group red when a group member rejects', async () => {
    const dots = await rejectedDots('GROUP_MEMBER')
    expect(dots.filter((dot) => dot === 'REJECTED')).toHaveLength(1)
    expect(dots.filter((dot) => dot === 'PENDING').length).toBe(dots.length - 1)
  })

  it('rejecting the auction also rejects the property and closes the case', async () => {
    const original = await prepare()
    const result = expectSuccessEnvelope(
      await decide(original, body(original, 'AUCTION', 'REJECT')),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
    expect(result.reviewCase.status).toBe('REJECTED')
    expect(result.workspace.subjects.property.status).toBe('REJECTED')
    expect(result.workspace.subjects.auction.status).toBe('REJECTED')
    const detail = await get(original.reviewCase.id, steward)
    expect(detail.workspace.actions.editProperty.eligible).toBe(false)
    expect(detail.workspace.actions.editAuction.eligible).toBe(false)
  })

  describe('after one subject was sent back', () => {
    async function sendBack(kind: 'PROPERTY' | 'AUCTION') {
      const detail = await prepare()
      expectSuccessEnvelope(await decide(detail, body(detail, kind)), 200)
      return get(detail.reviewCase.id)
    }

    it('keeps request changes and reject available only for the other subject', async () => {
      const returned = await sendBack('PROPERTY')
      expect(returned.workspace.actions.requestPropertyChanges.eligible).toBe(
        false
      )
      expect(returned.workspace.actions.rejectPropertyAndAuction.eligible).toBe(
        false
      )
      expect(returned.workspace.actions.requestAuctionChanges.eligible).toBe(
        true
      )
      expect(returned.workspace.actions.rejectAuction.eligible).toBe(true)
      expect(returned.workspace.actions.approvePair.eligible).toBe(false)
      const reverse = await sendBack('AUCTION')
      expect(reverse.workspace.actions.requestAuctionChanges.eligible).toBe(
        false
      )
      expect(reverse.workspace.actions.rejectAuction.eligible).toBe(false)
      expect(reverse.workspace.actions.requestPropertyChanges.eligible).toBe(
        true
      )
      expect(reverse.workspace.actions.rejectPropertyAndAuction.eligible).toBe(
        true
      )
    })

    it('lets the other subject also be sent back without touching the first', async () => {
      const returned = await sendBack('PROPERTY')
      const result = expectSuccessEnvelope(
        await decide(returned, body(returned, 'AUCTION')),
        200
      ).data as ReviewCaseApprovalWorkspaceOut
      expect(result.reviewCase.status).toBe('OPEN')
      expect(result.workspace.subjects.property.status).toBe(
        'CHANGES_REQUESTED'
      )
      expect(result.workspace.subjects.auction.status).toBe('CHANGES_REQUESTED')
      expect(result.workspace.caseVersion).toBe(
        returned.workspace.caseVersion + 1
      )
      expect(result.approval.feedback).toMatchObject({
        kind: 'REQUEST_CHANGES',
        subjectKind: 'AUCTION'
      })
    })

    it('rejects the whole pair from the other subject', async () => {
      const returned = await sendBack('PROPERTY')
      const result = expectSuccessEnvelope(
        await decide(returned, body(returned, 'AUCTION', 'REJECT')),
        200
      ).data as ReviewCaseApprovalWorkspaceOut
      expect(result.reviewCase.status).toBe('REJECTED')
      expect(result.workspace.subjects.property.status).toBe('REJECTED')
      expect(result.workspace.subjects.auction.status).toBe('REJECTED')
    })

    it('does not decide a subject that was already sent back', async () => {
      const returned = await sendBack('PROPERTY')
      const before = await state(returned.reviewCase.id)
      for (const decision of ['REQUEST_CHANGES', 'REJECT'] as const) {
        expectErrorEnvelope(
          await decide(returned, body(returned, 'PROPERTY', decision)),
          409,
          'REVIEW_CASE_SUBJECT_NOT_PENDING'
        )
      }
      expect(await state(returned.reviewCase.id)).toEqual(before)
    })

    it('still requires approval permission', async () => {
      const returned = await sendBack('PROPERTY')
      const before = await state(returned.reviewCase.id)
      expectErrorEnvelope(
        await decide(returned, body(returned, 'AUCTION'), steward),
        403,
        'FORBIDDEN'
      )
      expect(await state(returned.reviewCase.id)).toEqual(before)
    })

    it('rejects a stale case version without writes', async () => {
      const returned = await sendBack('PROPERTY')
      const before = await state(returned.reviewCase.id)
      expectErrorEnvelope(
        await decide(returned, {
          ...body(returned, 'AUCTION'),
          version: returned.workspace.caseVersion - 1
        }),
        409,
        'VERSION_CONFLICT'
      )
      expect(await state(returned.reviewCase.id)).toEqual(before)
    })
  })

  it.each([
    'version',
    'cycle',
    'candidateVersion',
    'candidateId',
    'propertyRevision',
    'auctionRevision',
    'hash',
    'subjectId'
  ] as const)('rejects stale %s without writes', async (field) => {
    const detail = await prepare()
    const payload = body(detail)
    if (field === 'version') payload.version++
    if (field === 'cycle') payload.cycle++
    if (field === 'candidateVersion') payload.candidateVersions[0]!.version++
    if (field === 'candidateId')
      payload.candidateVersions[0]!.candidateId = randomUUID()
    if (field === 'propertyRevision') payload.subjects.property.revision++
    if (field === 'auctionRevision') payload.subjects.auction.revision++
    if (field === 'hash') payload.subjects.auction.contentHash = 'e'.repeat(64)
    if (field === 'subjectId') payload.subjects.auction.id = randomUUID()
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await decide(detail, payload),
      409,
      field === 'hash'
        ? 'REVIEW_CASE_SUBJECT_CONTENT_CONFLICT'
        : 'VERSION_CONFLICT'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('does not require good auction data or a conflict-free property to request auction changes', async () => {
    const detail = await prepare()
    await app.prisma.reviewCase.update({
      where: { id: detail.reviewCase.id },
      data: { fieldSelections: { 'property.rooms': 'invalid-number' } }
    })
    const result = expectSuccessEnvelope(await decide(detail), 200)
      .data as ReviewCaseApprovalWorkspaceOut
    expect(result.workspace.subjects.auction.status).toBe('CHANGES_REQUESTED')
    expect(result.workspace.subjects.property.status).toBe('PENDING')
  })

  it('checks permissions and group order again on the decision', async () => {
    const detail = await prepare()
    const blocked = await app.prisma.reviewCaseApprovalStep.findFirstOrThrow({
      where: { reviewCaseId: detail.reviewCase.id, status: 'BLOCKED' },
      include: { group: true }
    })
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await decide(detail, body(detail), {}),
      401,
      'AUTHENTICATION_REQUIRED'
    )
    expectErrorEnvelope(
      await decide(detail, body(detail), steward),
      403,
      'FORBIDDEN'
    )
    expectErrorEnvelope(
      await decide(detail, body(detail), publisher),
      403,
      'FORBIDDEN'
    )
    expectErrorEnvelope(
      await decide(
        detail,
        { ...body(detail), groupId: blocked.groupId },
        actors[blocked.group.code]!
      ),
      403,
      'REVIEW_CASE_APPROVAL_STEP_FORBIDDEN'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('rejects missing legacy subject evidence without initializing records', async () => {
    const detail = await prepare(false)
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await decide(detail),
      409,
      'REVIEW_CASE_SUBJECTS_NOT_INITIALIZED'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it.each(['REJECTED', 'APPROVED', 'CHANGES_REQUESTED'] as const)(
    'does not change a subject already %s',
    async (status) => {
      const detail = await prepare()
      await subjectStore(app.prisma).updateMany({
        where: { reviewCaseId: detail.reviewCase.id, kind: 'AUCTION' },
        data: { status }
      })
      const before = await state(detail.reviewCase.id)
      expectErrorEnvelope(
        await decide(detail),
        409,
        'REVIEW_CASE_SUBJECT_NOT_PENDING'
      )
      expect(await state(detail.reviewCase.id)).toEqual(before)
    }
  )

  it('allows only one concurrent exception and rejects retries without duplicate decisions', async () => {
    const detail = await prepare()
    const responses = await Promise.all([
      decide(detail),
      decide(detail, body(detail, 'PROPERTY', 'REJECT'))
    ])
    expect(responses.map((item) => item.statusCode).sort()).toEqual([200, 409])
    const before = await state(detail.reviewCase.id)
    expect((await decide(detail)).statusCode).toBe(409)
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('rolls back subject status, round, candidates and audits on a lost subject version', async () => {
    const detail = await prepare()
    const before = await state(detail.reviewCase.id)
    const spy = vi
      .spyOn(subjectDao, 'decideReviewSubjectsByRevision')
      .mockResolvedValueOnce({ count: 0 })
    try {
      expectErrorEnvelope(await decide(detail), 409, 'VERSION_CONFLICT')
    } finally {
      spy.mockRestore()
    }
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('rolls back all decision writes if the scoped audit fails', async () => {
    const detail = await prepare()
    const before = await state(detail.reviewCase.id)
    const spy = vi
      .spyOn(auditService, 'recordAuditEvent')
      .mockRejectedValueOnce(new Error('Injected audit failure'))
    try {
      expectErrorEnvelope(await decide(detail), 500, 'INTERNAL_SERVER_ERROR')
    } finally {
      spy.mockRestore()
    }
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('cannot bypass scope through legacy decisions or resubmit a pair after an auction rejection', async () => {
    const detail = await prepare()
    const before = await state(detail.reviewCase.id)
    for (const decision of ['REJECT', 'REQUEST_CHANGES']) {
      expectErrorEnvelope(
        await app.inject({
          method: 'POST',
          url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/decisions`,
          headers: admin,
          payload: {
            version: detail.reviewCase.version,
            decision,
            groupId: body(detail).groupId,
            reasonNote: 'Legacy decision'
          }
        }),
        409,
        'REVIEW_CASE_PAIRED_WORKSPACE_REQUIRED'
      )
    }
    expect(await state(detail.reviewCase.id)).toEqual(before)
    expectSuccessEnvelope(
      await decide(detail, body(detail, 'AUCTION', 'REJECT')),
      200
    )
    const returned = await get(detail.reviewCase.id)
    const after = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await submitReviewCaseForApproval(
        app,
        steward,
        detail.reviewCase.id,
        returned.reviewCase.version
      ),
      409,
      'REVIEW_CASE_DECISION_CONFLICT'
    )
    expect(await state(detail.reviewCase.id)).toEqual(after)
  })

  it('serializes a scoped exception against final approval', async () => {
    const detail = await prepare()
    const {
      decision: _decision,
      subjectKind: _subjectKind,
      ...approval
    } = body(detail)
    const responses = await Promise.all([
      decide(detail),
      app.inject({
        method: 'POST',
        url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/approve`,
        headers: admin,
        payload: approval
      })
    ])
    expect(responses.map((item) => item.statusCode).sort()).toEqual([200, 409])
    const result = await get(detail.reviewCase.id)
    if (result.reviewCase.status === 'APPROVED') {
      expect(result.workspace.subjects.property.status).toBe('APPROVED')
      expect(result.workspace.subjects.auction.status).toBe('APPROVED')
    } else {
      expect(result.workspace.subjects.property.status).toBe('PENDING')
      expect(result.workspace.subjects.auction.status).toBe('CHANGES_REQUESTED')
    }
  })

  it('preserves historical paired sign-offs when a later approver requests changes', async () => {
    let detail = await prepare()
    const first = await app.prisma.reviewCaseApprovalStep.findFirstOrThrow({
      where: { reviewCaseId: detail.reviewCase.id, status: 'PENDING' },
      include: { group: true }
    })
    const {
      decision: _decision,
      subjectKind: _subjectKind,
      ...approval
    } = body(detail)
    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/approve`,
        headers: actors[first.group.code]!,
        payload: { ...approval, groupId: first.groupId }
      }),
      200
    )
    const history = await app.prisma.auditEvent.findMany({
      where: { targetId: first.id, action: 'REVIEW_CASE_PAIR_STEP_APPROVED' }
    })
    expect(history).toHaveLength(1)
    detail = await get(detail.reviewCase.id)
    const next = await app.prisma.reviewCaseApprovalStep.findFirstOrThrow({
      where: { reviewCaseId: detail.reviewCase.id, status: 'PENDING' },
      include: { group: true }
    })
    const result = expectSuccessEnvelope(
      await decide(
        detail,
        { ...body(detail), groupId: next.groupId },
        actors[next.group.code]!
      ),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
    expect(result.workspace.subjects.property.status).toBe('PENDING')
    expect(result.workspace.subjects.auction.status).toBe('CHANGES_REQUESTED')
    expect(result.workspace.signoffs.completed).toBe(0)
    expect(result.approval.approvalInProgress).toBe(false)
    expect(
      await app.prisma.auditEvent.findMany({
        where: { targetId: first.id, action: 'REVIEW_CASE_PAIR_STEP_APPROVED' }
      })
    ).toEqual(history)
  })

  it('rejects changed target content and a fully approved pair without changing catalogue data', async () => {
    const detail = await prepare()
    await app.prisma.reviewCase.update({
      where: { id: detail.reviewCase.id },
      data: { fieldSelections: { 'auction.bankBranch': 'Changed elsewhere' } }
    })
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await decide(detail),
      409,
      'REVIEW_CASE_SUBJECT_CONTENT_CONFLICT'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
    const pending = await prepare()
    const {
      decision: _decision,
      subjectKind: _subjectKind,
      ...approval
    } = body(pending)
    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/reviewCases/${pending.reviewCase.id}/approval-workspace/approve`,
        headers: admin,
        payload: approval
      }),
      200
    )
    const approved = await state(pending.reviewCase.id)
    expectErrorEnvelope(
      await decide(pending),
      409,
      'REVIEW_CASE_DECISION_CONFLICT'
    )
    expect(await state(pending.reviewCase.id)).toEqual(approved)
  })

  it('does not change a case already waiting for publication', async () => {
    const detail = await prepare()
    await app.prisma.reviewCase.update({
      where: { id: detail.reviewCase.id },
      data: { awaitingPublishAt: new Date() }
    })
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(await decide(detail), 409, 'VERSION_CONFLICT')
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('serializes a scoped exception against explicit Save', async () => {
    const detail = await prepare()
    const candidate = detail.workspace.candidateVersions[0]!
    const subject = detail.workspace.subjects.auction
    const responses = await Promise.all([
      decide(detail, body(detail, 'AUCTION', 'REJECT')),
      app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/draft`,
        headers: admin,
        payload: {
          version: detail.workspace.caseVersion,
          cycle: detail.workspace.cycle,
          candidateId: candidate.candidateId,
          candidateVersion: candidate.version,
          subjectKind: 'AUCTION',
          subjectId: subject.id,
          subjectRevision: subject.revision,
          corrections: { auction: { bankBranch: 'Concurrent correction' } },
          reasonCode: 'DATA_FIX'
        }
      })
    ])
    expect(responses.map((item) => item.statusCode).sort()).toEqual([200, 409])
    const result = await get(detail.reviewCase.id)
    const rejected = responses[0]!.statusCode === 200
    expect(result.workspace.subjects.property.status).toBe(
      rejected ? 'REJECTED' : 'PENDING'
    )
    expect(result.workspace.subjects.auction.status).toBe(
      rejected ? 'REJECTED' : 'PENDING'
    )
  })

  it('lets the steward reject the whole review after both subjects were sent back', async () => {
    let detail = await prepare()
    expectSuccessEnvelope(
      await decide(detail, body(detail, 'PROPERTY', 'REQUEST_CHANGES')),
      200
    )
    detail = await get(detail.reviewCase.id)
    expectSuccessEnvelope(
      await decide(detail, body(detail, 'AUCTION', 'REQUEST_CHANGES')),
      200
    )
    detail = await get(detail.reviewCase.id)
    const rejected = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/decisions`,
        headers: steward,
        payload: {
          version: detail.reviewCase.version,
          decision: 'REJECT',
          reasonCode: 'INVALID_DATA',
          reasonNote: 'This listing should not go live'
        }
      }),
      200
    ).data as { reviewCase: { status: string } }
    expect(rejected.reviewCase.status).toBe('REJECTED')
    const stored = await state(detail.reviewCase.id)
    expect(
      stored.reviewCase.subjects
        .filter((subject) => subject.cycle === stored.reviewCase.approvalCycle)
        .map((subject) => subject.status)
        .sort()
    ).toEqual(['REJECTED', 'REJECTED'])
    const rows = buildWorkflowRecords({
      properties: [],
      reviewCases: await findWorkflowReviewCases(app.prisma, [
        detail.reviewCase.id
      ]),
      approvedAuctionIds: new Map(),
      includeReviews: true
    })
    expect(
      rows.filter((row) => row.reviewCaseId === detail.reviewCase.id)
    ).toEqual([])
  })
})
