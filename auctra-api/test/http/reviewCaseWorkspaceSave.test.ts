import * as s3Client from '../../src/infra/s3'
import { createHash } from 'node:crypto'
import { subjectStore } from '../helpers/caseApprovalState'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import type { ReviewCaseApprovalWorkspaceOut } from '../../src/interfaces/reviewCaseApprovalWorkspace.interface'
import type { CandidateCorrectionPatch } from '../../src/schemas/candidateCorrection'
import type { ReviewCaseWorkspaceSaveBody } from '../../src/schemas/reviewCaseWorkspaceSave'
import * as subjectDao from '../../src/dao/reviewCaseSubject.dao'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { loginAsAdminHeader, loginHeaders } from '../helpers/authSession'
import { createUserInGroup, loginAsGroup } from '../helpers/rbac'
import {
  createPendingWorkspaceCase,
  initializeWorkspaceSubjects
} from '../helpers/approvalWorkspace'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { getAdminUserId } from '../helpers/testDatabase'

describe('explicit approval workspace Save', () => {
  let app: TestApp
  let admin: Record<string, string>
  let steward: Record<string, string>
  let legal: Record<string, string>
  let finance: Record<string, string>
  let publisher: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    admin = await loginAsAdminHeader(app)
    steward = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    publisher = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
    const legalUser = await createUserInGroup(app, { groupCode: 'LEGAL' })
    const financeUser = await createUserInGroup(app, { groupCode: 'FINANCE' })
    legal = await loginHeaders(app, legalUser.email!)
    finance = await loginHeaders(app, financeUser.email!)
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

  async function prepare(
    initialize = true,
    fieldSelections?: Prisma.InputJsonObject
  ) {
    const id = await createPendingWorkspaceCase(app, steward)
    if (fieldSelections)
      await app.prisma.reviewCase.update({
        where: { id },
        data: { fieldSelections, version: { increment: 1 } }
      })
    const detail = await get(id)
    if (initialize) await initializeWorkspaceSubjects(app, detail)
    return get(id)
  }

  function payload(
    detail: ReviewCaseApprovalWorkspaceOut,
    subjectKind: 'PROPERTY' | 'AUCTION',
    corrections: CandidateCorrectionPatch
  ): ReviewCaseWorkspaceSaveBody {
    const subject =
      detail.workspace.subjects[
        subjectKind === 'PROPERTY' ? 'property' : 'auction'
      ]
    const candidate = detail.contributions.find(
      (item) => item.queueDisposition === 'QUEUE'
    )!
    return {
      version: detail.reviewCase.version,
      cycle: detail.workspace.cycle,
      candidateId: candidate.candidateId,
      candidateVersion: candidate.version,
      subjectKind,
      subjectId: subject.id,
      subjectRevision: subject.revision,
      corrections,
      reasonCode: 'DATA_FIX'
    }
  }

  function save(id: string, body: ReviewCaseWorkspaceSaveBody, auth = admin) {
    return app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/reviewCases/${id}/approval-workspace/draft`,
      headers: { ...auth, 'content-type': 'application/json' },
      payload: body
    })
  }

  async function state(id: string) {
    return {
      reviewCase: await app.prisma.reviewCase.findUniqueOrThrow({
        where: { id },
        include: {
          candidates: true,
          approvalSteps: { orderBy: { id: 'asc' } }
        }
      }),
      audits: await app.prisma.auditEvent.count({
        where: {
          OR: [
            { targetId: id },
            {
              targetType: 'ingestion_candidate',
              targetId: {
                in: (
                  await app.prisma.ingestionCandidate.findMany({
                    where: { reviewCaseId: id },
                    select: { id: true }
                  })
                ).map((candidate) => candidate.id)
              }
            }
          ]
        }
      })
    }
  }

  it('uploads and removes media during approval without ending the round or changing sign-offs', async () => {
    const detail = await prepare()
    const candidate = detail.contributions.find(
      (item) => item.queueDisposition === 'QUEUE'
    )!
    const before = await state(detail.reviewCase.id)
    const checksumSha256 = createHash('sha256')
      .update(randomUUID())
      .digest('hex')
    const bucket = vi
      .spyOn(s3Client, 'ensureS3BucketExists')
      .mockResolvedValue(undefined)
    const put = vi
      .spyOn(s3Client, 'createPresignedPutUrl')
      .mockResolvedValue('https://s3.test/upload')
    const head = vi.spyOn(s3Client, 'headObjectByteSize').mockResolvedValue(256)
    const baseUrl =
      '/api/v1/operations/candidates/' + candidate.candidateId + '/documents'
    try {
      const minted = expectSuccessEnvelope(
        await app.inject({
          method: 'POST',
          url: baseUrl + '/upload-url',
          headers: admin,
          payload: {
            version: candidate.version,
            assetKind: 'PHOTO',
            originalFilename: 'review-photo.jpg',
            mimeType: 'image/jpeg',
            byteSize: 256,
            checksumSha256
          }
        }),
        200
      ).data as { assetId: string }
      expectSuccessEnvelope(
        await app.inject({
          method: 'POST',
          url: baseUrl + '/complete',
          headers: admin,
          payload: {
            version: candidate.version,
            assetId: minted.assetId,
            checksumSha256,
            byteSize: 256
          }
        }),
        200
      )
      const uploaded = await get(detail.reviewCase.id)
      expect(uploaded.workspace.subjects.property.revision).toBe(
        detail.workspace.subjects.property.revision! + 1
      )
      expect(uploaded.workspace.subjects.property.matchesCurrentDraft).toBe(
        true
      )
      expect(uploaded.workspace.subjects.auction).toEqual(
        detail.workspace.subjects.auction
      )
      expect(
        [
          ...uploaded.workspace.documents.property,
          ...uploaded.workspace.documents.unassigned
        ].some((image) => image.checksumSha256 === checksumSha256)
      ).toBe(true)
      expectErrorEnvelope(
        await app.inject({
          method: 'PATCH',
          url: baseUrl + '/' + checksumSha256 + '/visibility',
          headers: publisher,
          payload: { version: candidate.version + 1, isDeleted: true }
        }),
        403,
        'FORBIDDEN'
      )
      expectSuccessEnvelope(
        await app.inject({
          method: 'PATCH',
          url: baseUrl + '/' + checksumSha256 + '/visibility',
          headers: admin,
          payload: { version: candidate.version + 1, isDeleted: true }
        }),
        200
      )
      const removed = await get(detail.reviewCase.id)
      expect(
        [
          ...removed.workspace.documents.property,
          ...removed.workspace.documents.unassigned
        ].some((image) => image.checksumSha256 === checksumSha256)
      ).toBe(false)
      expect(removed.workspace.subjects.property.revision).toBe(
        detail.workspace.subjects.property.revision! + 2
      )
      expect(removed.workspace.subjects.property.matchesCurrentDraft).toBe(true)
      const after = await state(detail.reviewCase.id)
      expect(after.reviewCase.status).toBe('OPEN')
      expect(after.reviewCase.approvalCycle).toBe(
        before.reviewCase.approvalCycle
      )
      expect(after.reviewCase.approvalSteps).toEqual(
        before.reviewCase.approvalSteps
      )
    } finally {
      bucket.mockRestore()
      put.mockRestore()
      head.mockRestore()
    }
  })

  it('saves a property correction without ending the round or changing existing sign-offs and auction choices', async () => {
    let detail = await prepare(true, {
      'auction.bankBranch': 'Previously reviewed branch'
    })
    const legalStep = await app.prisma.reviewCaseApprovalStep.findFirstOrThrow({
      where: { reviewCaseId: detail.reviewCase.id, group: { code: 'LEGAL' } }
    })
    await app.prisma.reviewCaseApprovalStep.update({
      where: { id: legalStep.id },
      data: {
        status: 'APPROVED',
        decidedById: await getAdminUserId(app.prisma),
        decidedAt: new Date(),
        reasonNote: 'Earlier sign-off'
      }
    })
    detail = await get(detail.reviewCase.id)
    const before = await state(detail.reviewCase.id)
    const response = await save(
      detail.reviewCase.id,
      payload(detail, 'PROPERTY', {
        property: {
          title: 'Explicitly corrected title',
          isLoanAvailable: false
        }
      })
    )
    const result = expectSuccessEnvelope(response, 200)
      .data as ReviewCaseApprovalWorkspaceOut
    const after = await state(detail.reviewCase.id)
    expect(result.mergedDraft.property).toMatchObject({
      title: 'Explicitly corrected title',
      isLoanAvailable: false
    })
    expect(result.mergedDraft.auction).toEqual(detail.mergedDraft.auction)
    expect(result.workspace.subjects.property).toMatchObject({
      revision: 2,
      status: 'PENDING',
      matchesCurrentDraft: true
    })
    expect(result.workspace.subjects.auction).toEqual(
      detail.workspace.subjects.auction
    )
    expect(after.reviewCase.approvalSteps).toEqual(
      before.reviewCase.approvalSteps
    )
    expect(after.reviewCase.approvalCycle).toBe(before.reviewCase.approvalCycle)
    expect(after.reviewCase.submittedForApprovalAt).toEqual(
      before.reviewCase.submittedForApprovalAt
    )
    expect(after.reviewCase.version).toBe(before.reviewCase.version + 1)
    expect(after.reviewCase.candidates[0]!.status).toBe('PENDING_APPROVAL')
    expect(result.reviewCase.awaitingPublish).toBe(false)
  })

  it('lets the eligible approver save auction details without changing the property snapshot', async () => {
    const detail = await prepare()
    const result = expectSuccessEnvelope(
      await save(
        detail.reviewCase.id,
        payload(detail, 'AUCTION', {
          auction: {
            generalOfficerName: 'Reviewed officer',
            extensionDurationMinutes: 0
          }
        }),
        legal
      ),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
    expect(result.mergedDraft.auction).toMatchObject({
      generalOfficerName: 'Reviewed officer',
      extensionDurationMinutes: 0
    })
    expect(result.workspace.subjects.auction).toMatchObject({
      revision: 2,
      status: 'PENDING',
      matchesCurrentDraft: true
    })
    expect(result.workspace.subjects.property).toEqual(
      detail.workspace.subjects.property
    )
    expect(result.workspace.signoffs.completed).toBe(0)
  })

  it('supports explicit legacy Save without inventing subject records or decisions', async () => {
    const detail = await prepare(false)
    const result = expectSuccessEnvelope(
      await save(
        detail.reviewCase.id,
        payload(detail, 'PROPERTY', {
          property: { description: 'Saved description' }
        })
      ),
      200
    ).data as ReviewCaseApprovalWorkspaceOut
    expect(result.mergedDraft.property!.description).toBe('Saved description')
    expect(result.workspace.subjects.property.status).toBe('UNKNOWN')
    expect(
      await subjectStore(app.prisma).count({
        where: { reviewCaseId: detail.reviewCase.id }
      })
    ).toBe(0)
    expect(result.workspace.signoffs.completed).toBe(0)
  })

  it('leaves versions, snapshots and audits unchanged for a no-op Save', async () => {
    const detail = await prepare()
    const before = await state(detail.reviewCase.id)
    expectSuccessEnvelope(
      await save(
        detail.reviewCase.id,
        payload(detail, 'PROPERTY', {
          property: { title: detail.mergedDraft.property!.title ?? null }
        })
      ),
      200
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it.each([
    'version',
    'candidateVersion',
    'cycle',
    'subjectRevision',
    'subjectId',
    'candidateId'
  ] as const)(
    'rejects a stale or different %s without partial writes',
    async (field) => {
      const detail = await prepare()
      const body = payload(detail, 'PROPERTY', {
        property: { title: 'Must not save' }
      })
      if (field === 'subjectId' || field === 'candidateId')
        body[field] = randomUUID()
      else body[field] = body[field]! + 1
      const before = await state(detail.reviewCase.id)
      expectErrorEnvelope(
        await save(detail.reviewCase.id, body),
        409,
        'VERSION_CONFLICT'
      )
      expect(await state(detail.reviewCase.id)).toEqual(before)
    }
  )

  it('allows only one concurrent Save using the same case, candidate and subject versions', async () => {
    const detail = await prepare()
    const responses = await Promise.all(
      ['First', 'Second'].map((title) =>
        save(
          detail.reviewCase.id,
          payload(detail, 'PROPERTY', { property: { title } })
        )
      )
    )
    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 409
    ])
    const result = await get(detail.reviewCase.id)
    expect(result.workspace.subjects.property.revision).toBe(2)
    expect(result.reviewCase.version).toBe(detail.reviewCase.version + 1)
  })

  it('enforces approver membership and review state on Save', async () => {
    const detail = await prepare()
    const body = payload(detail, 'PROPERTY', {
      property: { title: 'Unauthorized' }
    })
    const before = await state(detail.reviewCase.id)
    expect((await save(detail.reviewCase.id, body, {})).statusCode).toBe(401)
    expect((await save(detail.reviewCase.id, body, publisher)).statusCode).toBe(
      403
    )
    expectErrorEnvelope(
      await save(detail.reviewCase.id, body, steward),
      409,
      'REVIEW_CASE_APPROVAL_IN_PROGRESS'
    )
    expectErrorEnvelope(
      await save(detail.reviewCase.id, body, finance),
      403,
      'REVIEW_CASE_APPROVAL_STEP_FORBIDDEN'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it.each(['REJECTED', 'APPROVED', 'CHANGES_REQUESTED'] as const)(
    'does not edit a subject that is %s',
    async (status) => {
      const detail = await prepare()
      await subjectStore(app.prisma).update({
        where: { id: detail.workspace.subjects.property.id! },
        data: { status }
      })
      const before = await state(detail.reviewCase.id)
      expectErrorEnvelope(
        await save(
          detail.reviewCase.id,
          payload(detail, 'PROPERTY', { property: { title: 'Not saved' } })
        ),
        409,
        'REVIEW_CASE_SUBJECT_NOT_PENDING'
      )
      expect(await state(detail.reviewCase.id)).toEqual(before)
    }
  )

  it('does not edit after final approval is waiting for publication', async () => {
    const detail = await prepare()
    await app.prisma.reviewCase.update({
      where: { id: detail.reviewCase.id },
      data: { awaitingPublishAt: new Date() }
    })
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await save(
        detail.reviewCase.id,
        payload(detail, 'PROPERTY', { property: { title: 'Not saved' } })
      ),
      409,
      'REVIEW_CASE_AWAITING_PUBLISH'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('refuses to replace the selected source auction while editing', async () => {
    const detail = await prepare()
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await save(
        detail.reviewCase.id,
        payload(detail, 'AUCTION', {
          auction: { sourceAuctionId: 'a-different-auction' }
        })
      ),
      409,
      'REVIEW_CASE_AUCTION_CHANGED'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('rolls back candidate, case, snapshot and audit writes when the subject update loses its version', async () => {
    const detail = await prepare()
    const before = await state(detail.reviewCase.id)
    const spy = vi
      .spyOn(subjectDao, 'updateEditableReviewCaseSubject')
      .mockResolvedValueOnce({ count: 0 })
    try {
      expectErrorEnvelope(
        await save(
          detail.reviewCase.id,
          payload(detail, 'PROPERTY', {
            property: { title: 'Rolled back title' }
          })
        ),
        409,
        'VERSION_CONFLICT'
      )
    } finally {
      spy.mockRestore()
    }
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })

  it('rolls back a Save when preserved merged selections fail validation', async () => {
    const detail = await prepare(true, {
      'auction.reservePrice.amount': 'invalid-amount'
    })
    const before = await state(detail.reviewCase.id)
    expectErrorEnvelope(
      await save(
        detail.reviewCase.id,
        payload(detail, 'PROPERTY', { property: { title: 'Rolled back' } })
      ),
      422,
      'REVIEW_CASE_INVALID'
    )
    expect(await state(detail.reviewCase.id)).toEqual(before)
  })
})
