import { backfillApprovalSignoffs } from '../../src/modules/operations/reviewCases/approval/signoffBackfill'
import { reviewSubjectsFromState } from '../../src/schemas/reviewCaseApprovalState'
import { subjectStore } from '../helpers/caseApprovalState'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ReviewCaseApprovalWorkspaceOut } from '../../src/interfaces/reviewCaseApprovalWorkspace.interface'
import type { ReviewCasePairSubmitBody } from '../../src/schemas/reviewCasePairSubmit'
import * as candidateDao from '../../src/dao/ingestionCandidate.dao'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { loginAsAdminHeader, loginHeaders } from '../helpers/authSession'
import { createUserInGroup, loginAsGroup } from '../helpers/rbac'
import {
  candidateFromRecord,
  createBatchData,
  createTestCrawlRun,
  sampleRecordFromFixture
} from '../helpers/ingestionPersistence'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'

describe('paired submission and resubmission', () => {
  let app: TestApp
  let admin: Record<string, string>
  let steward: Record<string, string>
  let approver: Record<string, string>
  beforeAll(async () => {
    app = await buildTestApp()
    admin = await loginAsAdminHeader(app)
    steward = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    const user = await createUserInGroup(app, { groupCode: 'LEGAL' })
    approver = await loginHeaders(app, user.email!)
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
  async function draft(
    options: {
      record?: ReturnType<typeof sampleRecordFromFixture>
      canonicalPropertyId?: string
      manual?: boolean
    } = {}
  ) {
    const record = structuredClone(options.record ?? sampleRecordFromFixture())
    if (!options.record) {
      record.sourceRecordId = `SUBMIT-${randomUUID()}`
      record.recordKey = `BAANKNET:${record.sourceRecordId}`
      record.auction.sourceAuctionId = `AUCTION-${randomUUID()}`
    }
    if (options.manual) delete record.auction.sourceAuctionId
    const run = await createTestCrawlRun(app.prisma)
    const batch = await app.prisma.ingestionBatch.create({
      data: createBatchData(run.id)
    })
    const reviewCase = await app.prisma.reviewCase.create({
      data: {
        reviewSubjectKey: `submit:${randomUUID()}`,
        caseType: options.canonicalPropertyId ? 'UPDATE' : 'CREATE',
        catalogueActionIntent: 'CREATE',
        canonicalPropertyId: options.canonicalPropertyId
      }
    })
    await app.prisma.ingestionCandidate.create({
      data: {
        ...candidateFromRecord(record, 'DRAFT'),
        batchId: batch.id,
        reviewCaseId: reviewCase.id
      }
    })
    return { detail: await get(reviewCase.id), record }
  }
  function body(
    detail: ReviewCaseApprovalWorkspaceOut
  ): ReviewCasePairSubmitBody {
    const ref = (kind: 'property' | 'auction') => {
      const subject = detail.workspace.subjects[kind]
      return subject.id
        ? {
            id: subject.id,
            revision: subject.revision!,
            contentHash: subject.contentHash!
          }
        : { id: null, revision: null, contentHash: null }
    }
    return {
      version: detail.workspace.caseVersion,
      cycle: detail.workspace.cycle,
      candidateVersions: detail.workspace.candidateVersions,
      subjects: { property: ref('property'), auction: ref('auction') }
    }
  }
  function submit(
    detail: ReviewCaseApprovalWorkspaceOut,
    payload = body(detail),
    headers = steward
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/submit`,
      headers,
      payload
    })
  }
  async function submitted(detail: ReviewCaseApprovalWorkspaceOut) {
    const result = expectSuccessEnvelope(await submit(detail), 200)
      .data as ReviewCaseApprovalWorkspaceOut
    expect(result.workspace.actions.approvePair.eligible).toBe(false)
    return get(result.reviewCase.id)
  }
  async function approve(detail: ReviewCaseApprovalWorkspaceOut) {
    return expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/approve`,
        headers: admin,
        payload: {
          ...body(detail),
          groupId: detail.workspace.signoffs.eligibleGroupIds[0]
        }
      }),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
  }
  async function exception(
    detail: ReviewCaseApprovalWorkspaceOut,
    subjectKind: 'PROPERTY' | 'AUCTION',
    decision = 'REQUEST_CHANGES',
    reasonNote = 'Review this subject again'
  ) {
    return expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/subject-decisions`,
        headers: admin,
        payload: {
          ...body(detail),
          groupId: detail.workspace.signoffs.eligibleGroupIds[0],
          subjectKind,
          decision,
          reasonNote
        }
      }),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
  }
  async function save(
    detail: ReviewCaseApprovalWorkspaceOut,
    kind: 'PROPERTY' | 'AUCTION'
  ) {
    const candidate = detail.workspace.candidateVersions[0]!
    const subject =
      detail.workspace.subjects[kind === 'PROPERTY' ? 'property' : 'auction']
    return expectSuccessEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/approval-workspace/draft`,
        headers: admin,
        payload: {
          version: detail.workspace.caseVersion,
          cycle: detail.workspace.cycle,
          candidateId: candidate.candidateId,
          candidateVersion: candidate.version,
          subjectKind: kind,
          subjectId: subject.id,
          subjectRevision: subject.revision,
          corrections:
            kind === 'PROPERTY'
              ? { property: { title: 'Corrected for resubmission' } }
              : { auction: { bankBranch: 'Corrected branch' } },
          reasonCode: 'DATA_FIX'
        }
      }),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
  }
  async function state(id: string) {
    const storedCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id },
      include: {
        approvalSteps: { orderBy: { id: 'asc' } },
        candidates: { orderBy: { id: 'asc' } }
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

  it('atomically initializes a genuine first round without approving or publishing', async () => {
    const { detail } = await draft()
    const before = await state(detail.reviewCase.id)
    const result = await submitted(detail)
    expect(result.workspace.cycle).toBe(1)
    expect(result.workspace.subjects.property).toMatchObject({
      status: 'PENDING',
      revision: 1,
      matchesCurrentDraft: true,
      approvalRetained: false
    })
    expect(result.workspace.subjects.auction).toMatchObject({
      status: 'PENDING',
      revision: 1,
      matchesCurrentDraft: true,
      approvalRetained: false
    })
    expect(result.workspace.subjects.property.subjectKey).toMatch(/^source:/)
    expect(result.workspace.subjects.auction.subjectKey).toMatch(/^source:/)
    expect(result.workspace.signoffs.completed).toBe(0)
    expect(result.workspace.actions.approvePair.eligible).toBe(true)
    expect(result.workspace.candidateVersions[0]!.version).toBe(
      detail.workspace.candidateVersions[0]!.version + 1
    )
    const after = await state(detail.reviewCase.id)
    expect(after.properties).toBe(before.properties)
    expect(after.auctions).toBe(before.auctions)
    expect(after.reviewCase.subjects).toHaveLength(2)
    expect(after.reviewCase.submittedForApprovalAt).not.toBeNull()
  })

  it('persists a stable internal identity for a manual auction without inventing a source ID', async () => {
    const first = await submitted((await draft({ manual: true })).detail)
    expect(first.workspace.subjects.auction.subjectKey).toMatch(/^manual:/)
    expect(first.mergedDraft.auction?.sourceAuctionId).toBeFalsy()
    const returned = await exception(first, 'PROPERTY')
    const second = await submitted(returned)
    expect(second.workspace.subjects.auction.subjectKey).toBe(
      first.workspace.subjects.auction.subjectKey
    )
    expect(second.workspace.subjects.auction.id).not.toBe(
      first.workspace.subjects.auction.id
    )
  })

  it.each(['PROPERTY', 'AUCTION'] as const)(
    'resubmits returned %s corrections into a new cycle and preserves prior cycle rows',
    async (kind) => {
      const original = await submitted((await draft()).detail)
      const returned = await exception(original, kind)
      const corrected = await save(returned, kind)
      const before = await state(corrected.reviewCase.id)
      const result = await submitted(corrected)
      const after = await state(result.reviewCase.id)
      const key = kind === 'PROPERTY' ? 'property' : 'auction'
      expect(result.workspace.previousSubjects[key]?.snapshotData).toEqual(
        original.workspace.subjects[key].snapshotData
      )
      expect(result.workspace.subjects[key].snapshotData).not.toEqual(
        result.workspace.previousSubjects[key]?.snapshotData
      )
      expect(result.workspace.cycle).toBe(original.workspace.cycle + 1)
      expect(result.workspace.subjects.property.status).toBe('PENDING')
      expect(result.workspace.subjects.auction.status).toBe('PENDING')
      expect(
        result.workspace.subjects[kind === 'PROPERTY' ? 'property' : 'auction']
          .revision
      ).toBe(
        corrected.workspace.subjects[
          kind === 'PROPERTY' ? 'property' : 'auction'
        ].revision
      )
      expect(
        after.reviewCase.subjects.filter(
          (item) => item.cycle === original.workspace.cycle
        )
      ).toEqual(before.reviewCase.subjects)
      expect(
        after.reviewCase.approvalSteps.filter(
          (item) => item.cycle === original.workspace.cycle
        )
      ).toEqual(before.reviewCase.approvalSteps)
      expect(after.reviewCase.fieldSelections).toEqual(
        before.reviewCase.fieldSelections
      )
      expect(after.properties).toBe(before.properties)
      expect(after.auctions).toBe(before.auctions)
    }
  )

  it('recovers a legacy sent-back baseline from the audited correction', async () => {
    const original = await submitted((await draft()).detail)
    const returned = await exception(original, 'PROPERTY')
    const audit = await app.prisma.auditEvent.findFirstOrThrow({
      where: {
        targetId: original.reviewCase.id,
        action: 'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED'
      }
    })
    const legacyBefore = { ...(audit.beforeData as Prisma.InputJsonObject) }
    delete legacyBefore.subjectSnapshots
    await app.prisma.auditEvent.update({
      where: { id: audit.id },
      data: { beforeData: legacyBefore }
    })
    const corrected = await save(returned, 'PROPERTY')
    const result = await submitted(corrected)
    expect(result.workspace.previousSubjects.property?.snapshotData).toEqual(
      original.workspace.subjects.property.snapshotData
    )
    expect(result.workspace.subjects.property.snapshotData).not.toEqual(
      original.workspace.subjects.property.snapshotData
    )
  })

  it.each(['PROPERTY', 'AUCTION'] as const)(
    'retains the unchanged accepted subject when only %s changes',
    async (changedKind) => {
      const first = await draft()
      const accepted = await approve(await submitted(first.detail))
      const sourceBefore = await state(accepted.reviewCase.id)
      const record = structuredClone(first.record)
      if (changedKind === 'PROPERTY')
        record.property.title = 'Changed property title'
      else record.auction.bankBranch = 'Changed auction branch'
      const update = await draft({
        record,
        canonicalPropertyId: accepted.reviewCase.canonicalPropertyId!
      })
      const result = await submitted(update.detail)
      const changed =
        result.workspace.subjects[
          changedKind === 'PROPERTY' ? 'property' : 'auction'
        ]
      const unchanged =
        result.workspace.subjects[
          changedKind === 'PROPERTY' ? 'auction' : 'property'
        ]
      expect(changed).toMatchObject({
        status: 'PENDING',
        approvalRetained: false
      })
      expect(unchanged).toMatchObject({
        status: 'APPROVED',
        approvalRetained: true
      })
      expect(result.workspace.actions.approvePair.eligible).toBe(true)
      const finished = await approve(result)
      expect(finished.workspace.subjects.property.status).toBe('APPROVED')
      expect(finished.workspace.subjects.auction.status).toBe('APPROVED')
      const events = await app.prisma.auditEvent.findMany({
        where: {
          targetId: {
            in: finished.workspace.signoffs.current.map((item) => item.id)
          },
          action: 'REVIEW_CASE_PAIR_STEP_APPROVED'
        }
      })
      expect(events).toHaveLength(3)
      for (const event of events)
        expect(event.afterData).toMatchObject({
          approvedSubjectKinds: [changedKind]
        })
      const sourceAfter = await state(accepted.reviewCase.id)
      expect(sourceAfter.reviewCase).toEqual(sourceBefore.reviewCase)
    }
  )

  it('reuses a completely unchanged approved pair but waits for the explicit final approval action', async () => {
    const first = await draft()
    const accepted = await approve(await submitted(first.detail))
    const next = await draft({
      record: first.record,
      canonicalPropertyId: accepted.reviewCase.canonicalPropertyId!
    })
    const before = await state(next.detail.reviewCase.id)
    const result = await submitted(next.detail)
    expect(result.reviewCase.status).toBe('OPEN')
    expect(result.workspace.signoffs.completed).toBe(3)
    expect(result.workspace.subjects.property.approvalRetained).toBe(true)
    expect(result.workspace.subjects.auction.approvalRetained).toBe(true)
    expect(result.workspace.actions.approvePair.eligible).toBe(true)
    expect((await state(result.reviewCase.id)).properties).toBe(
      before.properties
    )
    const finished = await approve(result)
    expect(finished.reviewCase.status).toBe('APPROVED')
    expect(
      await app.prisma.auditEvent.count({
        where: {
          targetId: {
            in: finished.workspace.signoffs.current.map((item) => item.id)
          },
          action: 'REVIEW_CASE_PAIR_STEP_APPROVED'
        }
      })
    ).toBe(0)
  })

  it('invalidates only a retained subject that the reviewer explicitly edits', async () => {
    const first = await draft()
    const accepted = await approve(await submitted(first.detail))
    const record = structuredClone(first.record)
    record.property.title = 'Property needs fresh review'
    const next = await submitted(
      (
        await draft({
          record,
          canonicalPropertyId: accepted.reviewCase.canonicalPropertyId!
        })
      ).detail
    )
    expect(next.workspace.subjects.auction.approvalRetained).toBe(true)
    expect(next.workspace.actions.editAuction.eligible).toBe(true)
    const saved = await save(next, 'AUCTION')
    expect(saved.workspace.subjects.auction).toMatchObject({
      status: 'PENDING',
      approvalRetained: false,
      revision: next.workspace.subjects.auction.revision! + 1
    })
    expect(saved.workspace.subjects.property).toEqual(
      next.workspace.subjects.property
    )
  })

  it('does not reopen a pair rejected from the auction on resubmission', async () => {
    const rejected = await exception(
      await submitted((await draft()).detail),
      'AUCTION',
      'REJECT'
    )
    // Rejecting the auction rejects the property and closes the case.
    expect(rejected.reviewCase.status).toBe('REJECTED')
    expect(rejected.workspace.subjects.property.status).toBe('REJECTED')
    expect(rejected.workspace.subjects.auction.status).toBe('REJECTED')
    const before = await state(rejected.reviewCase.id)
    const response = await submit(rejected)
    expect(response.statusCode).toBeGreaterThanOrEqual(400)
    expect(await state(rejected.reviewCase.id)).toEqual(before)
  })

  it.each([
    'version',
    'cycle',
    'candidateVersion',
    'candidateId',
    'subject'
  ] as const)('rejects stale %s without writes', async (field) => {
    const { detail } = await draft()
    const payload = body(detail)
    if (field === 'version') payload.version++
    if (field === 'cycle') payload.cycle++
    if (field === 'candidateVersion') payload.candidateVersions[0]!.version++
    if (field === 'candidateId')
      payload.candidateVersions[0]!.candidateId = randomUUID()
    if (field === 'subject')
      payload.subjects.property = {
        id: randomUUID(),
        revision: 1,
        contentHash: 'a'.repeat(64)
      }
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(await submit(detail, payload), 409, 'VERSION_CONFLICT')
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('checks review permission and rejects concurrent or repeated submissions', async () => {
    const { detail } = await draft()
    expectErrorEnvelope(
      await submit(detail, body(detail), {}),
      401,
      'AUTHENTICATION_REQUIRED'
    )
    expectErrorEnvelope(
      await submit(detail, body(detail), approver),
      403,
      'FORBIDDEN'
    )
    const responses = await Promise.all([submit(detail), submit(detail)])
    expect(responses.map((item) => item.statusCode).sort()).toEqual([200, 409])
    const current = await get(detail.reviewCase.id)
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await submit(current),
      409,
      'REVIEW_CASE_APPROVAL_IN_PROGRESS'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('rolls back initialized subjects, groups, case and audit evidence if candidate claiming fails', async () => {
    const { detail } = await draft()
    const before = await state(detail.reviewCase.id)
    const spy = vi
      .spyOn(candidateDao, 'updateIngestionCandidates')
      .mockResolvedValueOnce({ count: 0 })
    try {
      expectErrorEnvelope(await submit(detail), 409, 'VERSION_CONFLICT')
    } finally {
      spy.mockRestore()
    }
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('does not infer accepted identities or decisions from legacy catalogue status alone', async () => {
    const first = await draft()
    const accepted = await approve(await submitted(first.detail))
    await subjectStore(app.prisma).deleteMany({
      where: { reviewCaseId: accepted.reviewCase.id }
    })
    const before = await state(accepted.reviewCase.id)
    const result = await submitted(
      (
        await draft({
          record: first.record,
          canonicalPropertyId: accepted.reviewCase.canonicalPropertyId!
        })
      ).detail
    )
    expect(result.workspace.subjects.property).toMatchObject({
      status: 'PENDING',
      approvalRetained: false
    })
    expect(result.workspace.subjects.auction).toMatchObject({
      status: 'PENDING',
      approvalRetained: false
    })
    expect((await state(accepted.reviewCase.id)).reviewCase).toEqual(
      before.reviewCase
    )
  })

  it('rebuilds sign-offs, retained approvals and approval records from the audit log', async () => {
    const first = await draft()
    const accepted = await approve(await submitted(first.detail))
    const reused = await submitted(
      (
        await draft({
          record: first.record,
          canonicalPropertyId: accepted.reviewCase.canonicalPropertyId!
        })
      ).detail
    )
    const caseIds = [accepted.reviewCase.id, reused.reviewCase.id]
    const read = async () => ({
      signoffs: await app.prisma.approvalSignoff.findMany({
        where: { reviewCaseId: { in: caseIds } },
        omit: { id: true, createdAt: true },
        orderBy: [{ stepId: 'asc' }, { stepVersion: 'asc' }]
      }),
      retained: await app.prisma.retainedApproval.findMany({
        where: { reviewCaseId: { in: caseIds } },
        omit: { id: true, createdAt: true },
        orderBy: { subjectKind: 'asc' }
      }),
      cases: await app.prisma.reviewCase.findMany({
        where: { id: { in: caseIds } },
        select: { id: true, approvalRecord: true, pairedCycle: true },
        orderBy: { id: 'asc' }
      })
    })
    const written = await read()
    expect(
      written.cases.find((item) => item.id === accepted.reviewCase.id)
    ).toMatchObject({
      approvalRecord: { publicationPair: { cycle: 1 } },
      pairedCycle: 1
    })
    expect(written.signoffs.map((item) => item.kind).sort()).toEqual([
      'APPROVED',
      'APPROVED',
      'APPROVED',
      'CARRIED_FORWARD',
      'CARRIED_FORWARD',
      'CARRIED_FORWARD'
    ])
    expect(written.retained).toHaveLength(2)

    await app.prisma.approvalSignoff.deleteMany({
      where: { reviewCaseId: { in: caseIds } }
    })
    await app.prisma.retainedApproval.deleteMany({
      where: { reviewCaseId: { in: caseIds } }
    })
    await app.prisma.reviewCase.updateMany({
      where: { id: { in: caseIds } },
      data: { approvalRecord: Prisma.DbNull, pairedCycle: null }
    })
    await backfillApprovalSignoffs(app.prisma)
    expect(await read()).toEqual(written)
    const rerun = await backfillApprovalSignoffs(app.prisma)
    expect(
      rerun.signoffs +
        rerun.retained +
        rerun.approvalRecords +
        rerun.pairedCycles
    ).toBe(0)
  })

  it('backfills older sign-off audit rows as approving both subjects and malformed ones as neither', async () => {
    const first = await draft()
    const accepted = await approve(await submitted(first.detail))
    const stepIds = accepted.workspace.signoffs.current.map((item) => item.id)
    const events = await app.prisma.auditEvent.findMany({
      where: {
        targetId: { in: stepIds },
        action: 'REVIEW_CASE_PAIR_STEP_APPROVED'
      },
      orderBy: { createdAt: 'asc' }
    })
    expect(events.length).toBeGreaterThanOrEqual(2)
    const [legacy, malformed] = events
    const { approvedSubjectKinds: _kinds, ...legacyData } = legacy!
      .afterData as Record<string, unknown>
    await app.prisma.auditEvent.update({
      where: { id: legacy!.id },
      data: { afterData: legacyData as Prisma.InputJsonObject }
    })
    await app.prisma.auditEvent.update({
      where: { id: malformed!.id },
      data: {
        afterData: {
          ...(malformed!.afterData as Prisma.JsonObject),
          approvedSubjectKinds: ['PROPERTY', 'PROPERTY']
        }
      }
    })
    await app.prisma.approvalSignoff.deleteMany({
      where: { stepId: { in: stepIds } }
    })
    await backfillApprovalSignoffs(app.prisma)
    const rows = await app.prisma.approvalSignoff.findMany({
      where: { stepId: { in: [legacy!.targetId, malformed!.targetId] } }
    })
    const byStep = (id: string) => rows.find((row) => row.stepId === id)!
    expect(byStep(legacy!.targetId)).toMatchObject({
      approvesProperty: true,
      approvesAuction: true
    })
    expect(byStep(malformed!.targetId)).toMatchObject({
      approvesProperty: false,
      approvesAuction: false
    })
  })

  it('does not retain approvals when durable sign-off evidence is missing', async () => {
    const first = await draft()
    const accepted = await approve(await submitted(first.detail))
    await app.prisma.approvalSignoff.deleteMany({
      where: {
        stepId: {
          in: accepted.workspace.signoffs.current.map((item) => item.id)
        }
      }
    })
    const result = await submitted(
      (
        await draft({
          record: first.record,
          canonicalPropertyId: accepted.reviewCase.canonicalPropertyId!
        })
      ).detail
    )
    expect(result.workspace.subjects.property.approvalRetained).toBe(false)
    expect(result.workspace.subjects.auction.approvalRetained).toBe(false)
  })

  it('requires fresh review after an explicit change request even when the values did not change', async () => {
    const first = await draft()
    const accepted = await approve(await submitted(first.detail))
    const unchanged = await submitted(
      (
        await draft({
          record: first.record,
          canonicalPropertyId: accepted.reviewCase.canonicalPropertyId!
        })
      ).detail
    )
    const returned = await exception(unchanged, 'PROPERTY')
    expect(returned.workspace.subjects.auction).toMatchObject({
      status: 'APPROVED',
      approvalRetained: true
    })
    const result = await submitted(returned)
    expect(result.workspace.subjects.property).toMatchObject({
      status: 'PENDING',
      approvalRetained: false
    })
    expect(result.workspace.subjects.auction).toMatchObject({
      status: 'APPROVED',
      approvalRetained: true
    })
  })

  it('rejects the current pair without revoking retained historical approvals or changing the catalogue', async () => {
    const first = await draft()
    const accepted = await approve(await submitted(first.detail))
    const before = await state(accepted.reviewCase.id)
    const unchanged = await submitted(
      (
        await draft({
          record: first.record,
          canonicalPropertyId: accepted.reviewCase.canonicalPropertyId!
        })
      ).detail
    )
    const result = await exception(unchanged, 'PROPERTY', 'REJECT')
    expect(result.reviewCase.status).toBe('REJECTED')
    expect(result.workspace.subjects.property.status).toBe('REJECTED')
    expect(result.workspace.subjects.auction.status).toBe('REJECTED')
    expect(result.workspace.subjects.auction.approvalRetained).toBe(false)
    expect((await state(accepted.reviewCase.id)).reviewCase).toEqual(
      before.reviewCase
    )
    expect((await state(result.reviewCase.id)).properties).toBe(
      before.properties
    )
  })

  it('preserves original reviewer attribution through repeated retention and refuses to fabricate it when provenance is lost', async () => {
    const first = await draft()
    const accepted = await approve(await submitted(first.detail))
    const record = structuredClone(first.record)
    record.property.title = 'Changed property'
    const changed = await approve(
      await submitted(
        (
          await draft({
            record,
            canonicalPropertyId: accepted.reviewCase.canonicalPropertyId!
          })
        ).detail
      )
    )
    const prior = await app.prisma.retainedApproval.findFirstOrThrow({
      where: { reviewCaseId: changed.reviewCase.id }
    })
    const third = await submitted(
      (
        await draft({
          record,
          canonicalPropertyId: accepted.reviewCase.canonicalPropertyId!
        })
      ).detail
    )
    const auctionEvidence = await app.prisma.retainedApproval.findFirstOrThrow({
      where: { reviewCaseId: third.reviewCase.id, subjectKind: 'AUCTION' }
    })
    expect(auctionEvidence.reviewers).toEqual(prior.reviewers)
    await app.prisma.retainedApproval.deleteMany({
      where: { reviewCaseId: changed.reviewCase.id }
    })
    const fourth = await submitted(
      (
        await draft({
          record,
          canonicalPropertyId: accepted.reviewCase.canonicalPropertyId!
        })
      ).detail
    )
    expect(fourth.workspace.subjects.auction).toMatchObject({
      status: 'PENDING',
      approvalRetained: false
    })
    expect(fourth.workspace.subjects.property.approvalRetained).toBe(true)
  })

  it('requires fresh sign-offs after configured approval levels change', async () => {
    const first = await draft()
    const accepted = await approve(await submitted(first.detail))
    const group = await app.prisma.approverGroup.findFirstOrThrow()
    await app.prisma.approverGroup.update({
      where: { id: group.id },
      data: { level: group.level + 3 }
    })
    try {
      const result = await submitted(
        (
          await draft({
            record: first.record,
            canonicalPropertyId: accepted.reviewCase.canonicalPropertyId!
          })
        ).detail
      )
      expect(result.workspace.subjects.property.approvalRetained).toBe(false)
      expect(result.workspace.subjects.auction.approvalRetained).toBe(false)
    } finally {
      await app.prisma.approverGroup.update({
        where: { id: group.id },
        data: { level: group.level }
      })
    }
  })

  it('rejects invalid merged data and missing auctions without initializing evidence', async () => {
    const { detail } = await draft()
    await app.prisma.reviewCase.update({
      where: { id: detail.reviewCase.id },
      data: { fieldSelections: { 'auction.reservePrice.amount': 'invalid' } }
    })
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(await submit(detail), 422, 'REVIEW_CASE_INVALID')
    expect(await state(detail.reviewCase.id)).toEqual(before)
    const missing = await draft()
    await app.prisma.ingestionCandidate.update({
      where: { id: missing.detail.workspace.candidateVersions[0]!.candidateId },
      data: {
        rawData: { ...missing.record, auction: null } as Prisma.InputJsonObject,
        normalizedData: {
          property: missing.record.property
        } as Prisma.InputJsonObject
      }
    })
    const missingBefore = await state(missing.detail.reviewCase.id)
    expectErrorEnvelope(
      await submit(missing.detail),
      422,
      'REVIEW_CASE_PAIR_REQUIRED'
    )
    expect(await state(missing.detail.reviewCase.id)).toEqual(missingBefore)
  })

  it('cannot replace existing prior subject references with unknown markers on resubmission', async () => {
    const returned = await exception(
      await submitted((await draft()).detail),
      'AUCTION'
    )
    const payload = body(returned)
    payload.subjects.auction = { id: null, revision: null, contentHash: null }
    const before = await state(returned.reviewCase.id)
    expectErrorEnvelope(
      await submit(returned, payload),
      409,
      'VERSION_CONFLICT'
    )
    expect(await state(returned.reviewCase.id)).toEqual(before)
  })

  it('does not allow the legacy draft route to bypass scoped snapshot revisions', async () => {
    const detail = await submitted((await draft()).detail)
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/reviewCases/${detail.reviewCase.id}/draft`,
        headers: admin,
        payload: {
          version: detail.reviewCase.version,
          fieldSelections: { 'auction.bankBranch': 'Bypass retained evidence' }
        }
      }),
      409,
      'REVIEW_CASE_PAIRED_WORKSPACE_REQUIRED'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('does not transfer accepted content to a different canonical property', async () => {
    const first = await draft()
    const accepted = await approve(await submitted(first.detail))
    const other = await approve(await submitted((await draft()).detail))
    expect(other.reviewCase.canonicalPropertyId).not.toBe(
      accepted.reviewCase.canonicalPropertyId
    )
    const result = await submitted(
      (
        await draft({
          record: first.record,
          canonicalPropertyId: other.reviewCase.canonicalPropertyId!
        })
      ).detail
    )
    expect(result.workspace.subjects.property.approvalRetained).toBe(false)
    expect(result.workspace.subjects.auction.approvalRetained).toBe(false)
  })

  it('rejects a corrupted previous snapshot rather than rebuilding its history implicitly', async () => {
    const returned = await exception(
      await submitted((await draft()).detail),
      'PROPERTY'
    )
    await subjectStore(app.prisma).update({
      where: { id: returned.workspace.subjects.property.id! },
      data: { snapshotData: { data: null } }
    })
    const before = await state(returned.reviewCase.id)
    expectErrorEnvelope(
      await submit(returned),
      409,
      'REVIEW_CASE_SUBJECT_CONTENT_CONFLICT'
    )
    expect(await state(returned.reviewCase.id)).toEqual(before)
  })
  it('keeps earlier requests and corrections in subject activity across rounds', async () => {
    let detail = await submitted((await draft()).detail)
    detail = await exception(
      detail,
      'PROPERTY',
      'REQUEST_CHANGES',
      'Correct the address'
    )
    detail = await save(detail, 'PROPERTY')
    detail = await submitted(detail)
    detail = await exception(
      detail,
      'PROPERTY',
      'REQUEST_CHANGES',
      'Change the pincode'
    )
    const history = detail.approval.activity!.property
    expect(
      history.items
        .filter(
          (item) => item.action === 'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED'
        )
        .map((item) => item.reasonNote)
    ).toEqual(['Change the pincode', 'Correct the address'])
    expect(
      history.items.find((item) => item.action === 'REVIEW_CASE_DRAFT_UPDATED')!
        .changes
    ).toContainEqual(
      expect.objectContaining({
        path: 'property.title',
        after: 'Corrected for resubmission'
      })
    )
    expect(
      history.items
        .filter((item) => item.action === 'REVIEW_CASE_SUBMITTED_FOR_APPROVAL')
        .map((item) => item.cycle)
    ).toEqual([2, 1])
    expect(
      detail.approval.activity!.auction.items.some(
        (item) =>
          item.reasonNote === 'Correct the address' ||
          item.reasonNote === 'Change the pincode'
      )
    ).toBe(false)
    expect(
      history.items.find((item) => item.reasonNote === 'Correct the address')!
        .actorName
    ).toBeTruthy()
  })

  it('paginates all activity without dropping same-time entries or leaking subject events', async () => {
    const detail = await submitted((await draft()).detail)
    const id = detail.reviewCase.id
    const createdAt = new Date('2020-01-01T00:00:00Z')
    await app.prisma.auditEvent.createMany({
      data: Array.from({ length: 45 }, (_, index) => ({
        actorType: 'HUMAN' as const,
        requestId: randomUUID(),
        action: 'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED',
        targetType: 'review_case',
        targetId: id,
        afterData: { subjectKind: 'PROPERTY', cycle: index + 1 },
        reasonNote: 'Historical request ' + index,
        createdAt
      }))
    })
    const first = await get(id)
    expect(first.approval.activity!.property.total).toBeGreaterThanOrEqual(46)
    expect(first.approval.activity!.property.items).toHaveLength(20)
    const seen = new Set<string>()
    let cursor: string | null = null
    let total = 0
    do {
      const query = new URLSearchParams({
        subjectKind: 'PROPERTY',
        limit: '7',
        ...(cursor ? { cursor } : {})
      })
      const response = expectSuccessEnvelope(
        await app.inject({
          method: 'GET',
          url: '/api/v1/operations/reviewCases/' + id + '/activity?' + query,
          headers: admin
        }),
        200
      ).data as {
        items: Array<{ id: string }>
        nextCursor: string | null
        total: number
      }
      for (const item of response.items) {
        expect(seen.has(item.id)).toBe(false)
        seen.add(item.id)
      }
      cursor = response.nextCursor
      total = response.total
    } while (cursor)
    expect(seen.size).toBe(total)
    expect(
      first.approval.activity!.auction.items.some((item) =>
        item.reasonNote?.startsWith('Historical request')
      )
    ).toBe(false)
    for (const query of [
      'subjectKind=PROPERTY&cursor=bad',
      'subjectKind=OTHER',
      'subjectKind=PROPERTY&limit=0'
    ]) {
      expectErrorEnvelope(
        await app.inject({
          method: 'GET',
          url: '/api/v1/operations/reviewCases/' + id + '/activity?' + query,
          headers: admin
        }),
        400,
        query.includes('cursor=') ? 'INVALID_CURSOR' : 'INVALID_QUERY'
      )
    }
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url:
          '/api/v1/operations/reviewCases/' +
          randomUUID() +
          '/activity?subjectKind=PROPERTY',
        headers: admin
      }),
      404,
      'REVIEW_CASE_NOT_FOUND'
    )
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url:
          '/api/v1/operations/reviewCases/' +
          id +
          '/activity?subjectKind=PROPERTY'
      }),
      401,
      'AUTHENTICATION_REQUIRED'
    )
  })
})
