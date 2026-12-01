import { reviewSubjectsFromState } from '../../src/schemas/reviewCaseApprovalState'
import { subjectStore } from '../helpers/caseApprovalState'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ReviewCaseApprovalWorkspaceOut } from '../../src/interfaces/reviewCaseApprovalWorkspace.interface'
import type { ReviewCasePairApprovalBody } from '../../src/schemas/reviewCasePairApproval'
import * as subjectDao from '../../src/dao/reviewCaseSubject.dao'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { loginAsAdminHeader, loginHeaders } from '../helpers/authSession'
import { createUserInGroup, loginAsGroup } from '../helpers/rbac'
import {
  createPendingWorkspaceCase,
  initializeWorkspaceSubjects
} from '../helpers/approvalWorkspace'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import {
  candidateFromRecord,
  sampleRecordFromFixture
} from '../helpers/ingestionPersistence'

describe('atomic paired approval', () => {
  let app: TestApp
  let admin: Record<string, string>
  let steward: Record<string, string>
  const actors: Record<string, Record<string, string>> = {}
  beforeAll(async () => {
    app = await buildTestApp()
    admin = await loginAsAdminHeader(app)
    steward = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    for (const groupCode of ['BANK', 'LEGAL', 'FINANCE']) {
      const user = await createUserInGroup(app, { groupCode })
      actors[groupCode] = await loginHeaders(app, user.email!)
    }
  })
  afterAll(async () => {
    await app.close()
  })

  async function get(id: string) {
    return expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/reviewCases/${id}/approval-workspace`,
        headers: admin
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
    detail: ReviewCaseApprovalWorkspaceOut
  ): ReviewCasePairApprovalBody {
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
      reasonCode: 'DATA_REVIEWED'
    }
  }
  function approve(
    detail: ReviewCaseApprovalWorkspaceOut,
    auth = admin,
    payload = body(detail)
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/approve`,
      headers: auth,
      payload
    })
  }
  async function state(id: string) {
    const storedCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id },
      include: {
        candidates: true,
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
      properties: await app.prisma.property.count(),
      auctions: await app.prisma.auction.count()
    }
  }
  async function approveAsNext(detail: ReviewCaseApprovalWorkspaceOut) {
    const steps = await app.prisma.reviewCaseApprovalStep.findMany({
      where: {
        reviewCaseId: detail.reviewCase.id,
        cycle: detail.workspace.cycle
      },
      include: { group: true },
      orderBy: { level: 'asc' }
    })
    const next = steps.find((item) => item.status === 'PENDING')!
    const payload = { ...body(detail), groupId: next.groupId }
    return expectSuccessEnvelope(
      await approve(detail, actors[next.group.code]!, payload),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
  }

  it('records one group decision for both revisions, then completes both only after all groups approve', async () => {
    let detail = await prepare()
    const cycle = detail.workspace.cycle
    const before = await state(detail.reviewCase.id)
    detail = await approveAsNext(detail)
    expect(detail.reviewCase.status).toBe('OPEN')
    expect(detail.workspace.signoffs.completed).toBe(1)
    expect(detail.workspace.subjects.property.status).toBe('PENDING')
    expect(detail.workspace.subjects.auction.status).toBe('PENDING')
    expect((await state(detail.reviewCase.id)).properties).toBe(
      before.properties
    )
    detail = await approveAsNext(detail)
    detail = await approveAsNext(detail)
    expect(detail.reviewCase.status).toBe('APPROVED')
    expect(detail.workspace.subjects.property.status).toBe('APPROVED')
    expect(detail.workspace.subjects.auction.status).toBe('APPROVED')
    expect(detail.workspace.signoffs.completed).toBe(3)
    expect(detail.mergedDraft.property).toEqual(
      (detail.workspace.subjects.property.snapshotData as { data: unknown })
        .data
    )
    expect(detail.mergedDraft.auction).toEqual(
      (detail.workspace.subjects.auction.snapshotData as { data: unknown }).data
    )
    expect(detail.workspace.publication).toEqual({
      approvalPrerequisitesMet: true,
      blockers: ['PUBLICATION_CHECK_REQUIRED']
    })
    expect(
      detail.workspace.signoffs.current.every(
        (item) => item.matchesCurrentSubjects
      )
    ).toBe(true)
    expect(detail.workspace.cycle).toBe(cycle)
    const property = await app.prisma.property.findUniqueOrThrow({
      where: { id: detail.reviewCase.canonicalPropertyId! }
    })
    expect(property.status).not.toBe('ACTIVE')
  })

  it('retains the Superadmin override and creates paired evidence for every required group', async () => {
    const detail = await prepare()
    const result = expectSuccessEnvelope(await approve(detail), 200)
      .data as ReviewCaseApprovalWorkspaceOut
    expect(result.reviewCase.status).toBe('APPROVED')
    expect(result.workspace.signoffs.completed).toBe(3)
    expect(result.workspace.subjects.property.status).toBe('APPROVED')
    expect(result.workspace.subjects.auction.status).toBe('APPROVED')
  })

  it.each([
    'version',
    'cycle',
    'candidate',
    'missingCandidate',
    'propertyRevision',
    'auctionRevision',
    'propertyHash',
    'auctionHash',
    'subjectId'
  ] as const)('rejects stale %s without partial writes', async (kind) => {
    const detail = await prepare()
    const payload = body(detail)
    if (kind === 'version') payload.version++
    if (kind === 'cycle') payload.cycle++
    if (kind === 'candidate') payload.candidateVersions[0]!.version++
    if (kind === 'missingCandidate')
      payload.candidateVersions[0]!.candidateId = randomUUID()
    if (kind === 'propertyRevision') payload.subjects.property.revision++
    if (kind === 'auctionRevision') payload.subjects.auction.revision++
    if (kind === 'propertyHash')
      payload.subjects.property.contentHash = 'b'.repeat(64)
    if (kind === 'auctionHash')
      payload.subjects.auction.contentHash = 'b'.repeat(64)
    if (kind === 'subjectId') payload.subjects.auction.id = randomUUID()
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await approve(detail, admin, payload),
      409,
      kind === 'propertyHash' || kind === 'auctionHash'
        ? 'REVIEW_CASE_SUBJECT_CONTENT_CONFLICT'
        : 'VERSION_CONFLICT'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('refuses missing legacy evidence and never initializes subjects as a side effect', async () => {
    const detail = await prepare(false)
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await approve(detail),
      409,
      'REVIEW_CASE_SUBJECTS_NOT_INITIALIZED'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('rejects out-of-order groups and unauthorized actors', async () => {
    const detail = await prepare()
    const blocked = await app.prisma.reviewCaseApprovalStep.findFirstOrThrow({
      where: { reviewCaseId: detail.reviewCase.id, status: 'BLOCKED' },
      include: { group: true }
    })
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await approve(detail, actors[blocked.group.code]!, {
        ...body(detail),
        groupId: blocked.groupId
      }),
      403,
      'REVIEW_CASE_APPROVAL_STEP_FORBIDDEN'
    )
    expectErrorEnvelope(await approve(detail, steward), 403, 'FORBIDDEN')
    expectErrorEnvelope(
      await approve(detail, {}),
      401,
      'AUTHENTICATION_REQUIRED'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('allows one concurrent decision and rejects retries without duplicate approvals', async () => {
    const detail = await prepare()
    const responses = await Promise.all([approve(detail), approve(detail)])
    expect(responses.map((item) => item.statusCode).sort()).toEqual([200, 409])
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await approve(detail),
      409,
      'REVIEW_CASE_DECISION_CONFLICT'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('rolls back sign-offs, subjects, catalogue and audit events if completion fails', async () => {
    const detail = await prepare()
    const before = await state(detail.reviewCase.id)
    const spy = vi
      .spyOn(subjectDao, 'approvePendingPairSubjects')
      .mockResolvedValueOnce({ count: 0 })
    try {
      expectErrorEnvelope(await approve(detail), 409, 'VERSION_CONFLICT')
    } finally {
      spy.mockRestore()
    }
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('does not let legacy approval or correction endpoints bypass paired evidence', async () => {
    const detail = await prepare()
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/decisions`,
        headers: admin,
        payload: {
          version: detail.reviewCase.version,
          decision: 'APPROVE',
          groupId: body(detail).groupId
        }
      }),
      409,
      'REVIEW_CASE_PAIRED_WORKSPACE_REQUIRED'
    )
    const candidate = detail.workspace.candidateVersions[0]!
    expectErrorEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/candidates/${candidate.candidateId}`,
        headers: admin,
        payload: {
          version: candidate.version,
          corrections: { property: { title: 'Bypass' } },
          reasonCode: 'DATA_FIX'
        }
      }),
      409,
      'REVIEW_CASE_PAIRED_WORKSPACE_REQUIRED'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('requires fresh sign-offs after a saved edit, while preserving the round and historical decisions', async () => {
    let detail = await approveAsNext(await prepare())
    const cycle = detail.workspace.cycle
    const approvedStep = detail.workspace.signoffs.current.find(
      (item) => item.status === 'APPROVED'
    )!
    const candidate = detail.workspace.candidateVersions[0]!
    const property = detail.workspace.subjects.property
    expectSuccessEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/draft`,
        headers: admin,
        payload: {
          version: detail.reviewCase.version,
          cycle,
          candidateId: candidate.candidateId,
          candidateVersion: candidate.version,
          subjectKind: 'PROPERTY',
          subjectId: property.id,
          subjectRevision: property.revision,
          corrections: { property: { title: 'Corrected during approval' } },
          reasonCode: 'DATA_FIX'
        }
      }),
      200
    )
    detail = await get(detail.reviewCase.id)
    expect(detail.workspace.signoffs.completed).toBe(0)
    expect(
      detail.workspace.signoffs.current.find(
        (item) => item.id === approvedStep.id
      )
    ).toMatchObject({ status: 'APPROVED', matchesCurrentSubjects: false })
    const oldStep = await app.prisma.reviewCaseApprovalStep.findUniqueOrThrow({
      where: { id: approvedStep.id },
      include: { group: true }
    })
    detail = expectSuccessEnvelope(
      await approve(detail, actors[oldStep.group.code]!, {
        ...body(detail),
        groupId: oldStep.groupId
      }),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
    expect(detail.workspace.signoffs.completed).toBe(1)
    expect(detail.workspace.cycle).toBe(cycle)
    expect(
      await app.prisma.auditEvent.count({
        where: {
          targetId: oldStep.id,
          action: 'REVIEW_CASE_PAIR_STEP_APPROVED'
        }
      })
    ).toBe(2)
  })

  it('serializes Save against approval without partial state or deadlocks', async () => {
    const detail = await prepare()
    const candidate = detail.workspace.candidateVersions[0]!
    const property = detail.workspace.subjects.property
    const responses = await Promise.all([
      approve(detail),
      app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/draft`,
        headers: admin,
        payload: {
          version: detail.reviewCase.version,
          cycle: detail.workspace.cycle,
          candidateId: candidate.candidateId,
          candidateVersion: candidate.version,
          subjectKind: 'PROPERTY',
          subjectId: property.id,
          subjectRevision: property.revision,
          corrections: { property: { title: 'Concurrent edit' } },
          reasonCode: 'DATA_FIX'
        }
      })
    ])
    expect(responses.map((item) => item.statusCode).sort()).toEqual([200, 409])
  })

  it.each(['PROPERTY', 'AUCTION'] as const)(
    'refuses approval when %s is rejected',
    async (kind) => {
      const detail = await prepare()
      await subjectStore(app.prisma).updateMany({
        where: { reviewCaseId: detail.reviewCase.id, kind },
        data: { status: 'REJECTED' }
      })
      const before = await state(detail.reviewCase.id)
      expectErrorEnvelope(
        await approve(detail),
        409,
        'REVIEW_CASE_SUBJECT_NOT_PENDING'
      )
      expect(await state(detail.reviewCase.id)).toEqual(before)
    }
  )

  it('rejects unsaved subject drift even when the client supplies the stored hash', async () => {
    const detail = await prepare()
    await app.prisma.reviewCase.update({
      where: { id: detail.reviewCase.id },
      data: { fieldSelections: { 'property.title': 'Changed by another path' } }
    })
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await approve(detail),
      409,
      'REVIEW_CASE_SUBJECT_CONTENT_CONFLICT'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('rejects invalid merged review data before any sign-off or catalogue write', async () => {
    const detail = await prepare()
    await app.prisma.reviewCase.update({
      where: { id: detail.reviewCase.id },
      data: { fieldSelections: { 'auction.reservePrice.amount': 'invalid' } }
    })
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(await approve(detail), 422, 'REVIEW_CASE_INVALID')
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('does not approve additional auction observations outside the selected pair', async () => {
    let detail = await prepare()
    const primary = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: detail.workspace.candidateVersions[0]!.candidateId }
    })
    const record = structuredClone(sampleRecordFromFixture())
    record.sourceRecordId = `EXTRA-${randomUUID()}`
    record.recordKey = `BAANKNET:${record.sourceRecordId}`
    await app.prisma.ingestionCandidate.create({
      data: {
        ...candidateFromRecord(record, 'DRAFT'),
        status: 'PENDING_APPROVAL',
        batchId: primary.batchId,
        reviewCaseId: detail.reviewCase.id
      }
    })
    detail = await get(detail.reviewCase.id)
    expect(detail.workspace.actions.approvePair.eligible).toBe(false)
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await approve(detail),
      422,
      'REVIEW_CASE_MULTIPLE_AUCTIONS'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('keeps a live property unchanged until publication after the pair is approved', async () => {
    const initial = expectSuccessEnvelope(await approve(await prepare()), 200)
      .data as ReviewCaseApprovalWorkspaceOut
    const propertyId = initial.reviewCase.canonicalPropertyId!
    await app.prisma.property.update({
      where: { id: propertyId },
      data: { status: 'ACTIVE' }
    })
    const before = await app.prisma.property.findUniqueOrThrow({
      where: { id: propertyId }
    })
    const pending = await prepare(false)
    await app.prisma.reviewCase.update({
      where: { id: pending.reviewCase.id },
      data: {
        canonicalPropertyId: propertyId,
        caseType: 'UPDATE',
        catalogueActionIntent: 'UPDATE',
        fieldSelections: {
          'property.title': 'Approved update held for publication'
        }
      }
    })
    let detail = await get(pending.reviewCase.id)
    await initializeWorkspaceSubjects(app, detail)
    detail = await get(detail.reviewCase.id)
    const result = expectSuccessEnvelope(await approve(detail), 200)
      .data as ReviewCaseApprovalWorkspaceOut
    expect(result.reviewCase).toMatchObject({
      status: 'OPEN',
      awaitingPublish: true
    })
    expect(result.workspace.subjects.property.status).toBe('APPROVED')
    expect(result.workspace.subjects.auction.status).toBe('APPROVED')
    expect(result.workspace.signoffs.completed).toBe(3)
    expect(
      await app.prisma.property.findUniqueOrThrow({ where: { id: propertyId } })
    ).toEqual(before)
  })
})
