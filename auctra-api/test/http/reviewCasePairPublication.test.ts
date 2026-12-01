import { subjectStore } from '../helpers/caseApprovalState'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ReviewCaseApprovalWorkspaceOut } from '../../src/interfaces/reviewCaseApprovalWorkspace.interface'
import * as propertyDao from '../../src/dao/property.dao'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { loginAsAdminHeader } from '../helpers/authSession'
import { loginAsGroup } from '../helpers/rbac'
import {
  candidateFromRecord,
  createBatchData,
  createTestCrawlRun,
  sampleRecordFromFixture
} from '../helpers/ingestionPersistence'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'

describe('paired publication', () => {
  let app: TestApp
  let admin: Record<string, string>
  let publisher: Record<string, string>
  let steward: Record<string, string>
  beforeAll(async () => {
    app = await buildTestApp()
    admin = await loginAsAdminHeader(app)
    publisher = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
    steward = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
  })
  afterAll(async () => {
    await app.close()
  })
  function refs(detail: ReviewCaseApprovalWorkspaceOut) {
    const ref = (kind: 'property' | 'auction') => {
      const item = detail.workspace.subjects[kind]
      return {
        id: item.id,
        revision: item.revision,
        contentHash: item.contentHash
      }
    }
    return {
      version: detail.workspace.caseVersion,
      cycle: detail.workspace.cycle,
      candidateVersions: detail.workspace.candidateVersions,
      subjects: { property: ref('property'), auction: ref('auction') }
    }
  }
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
  async function accepted(
    options: {
      record?: ReturnType<typeof sampleRecordFromFixture>
      propertyId?: string
      manual?: boolean
    } = {}
  ) {
    const record = structuredClone(options.record ?? sampleRecordFromFixture())
    if (!options.record) {
      record.property.title = 'Property ready for publication'
      record.sourceRecordId = `PUBLICATION-${randomUUID()}`
      record.recordKey = `BAANKNET:${record.sourceRecordId}`
      record.auction.sourceAuctionId = randomUUID()
    }
    if (options.manual) delete record.auction.sourceAuctionId
    const run = await createTestCrawlRun(app.prisma)
    const batch = await app.prisma.ingestionBatch.create({
      data: createBatchData(run.id)
    })
    const reviewCase = await app.prisma.reviewCase.create({
      data: {
        reviewSubjectKey: `publication:${randomUUID()}`,
        caseType: options.propertyId ? 'UPDATE' : 'CREATE',
        catalogueActionIntent: 'CREATE',
        canonicalPropertyId: options.propertyId
      }
    })
    await app.prisma.ingestionCandidate.create({
      data: {
        ...candidateFromRecord(record, 'DRAFT'),
        batchId: batch.id,
        reviewCaseId: reviewCase.id
      }
    })
    let detail = await get(reviewCase.id)
    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/reviewCases/${reviewCase.id}/approval-workspace/submit`,
        headers: steward,
        payload: refs(detail)
      }),
      200
    )
    detail = await get(reviewCase.id)
    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/reviewCases/${reviewCase.id}/approval-workspace/approve`,
        headers: admin,
        payload: {
          ...refs(detail),
          groupId: detail.workspace.signoffs.eligibleGroupIds[0]
        }
      }),
      200
    )
    detail = await get(reviewCase.id)
    const property = await app.prisma.property.findUniqueOrThrow({
      where: { id: detail.reviewCase.canonicalPropertyId! }
    })
    return {
      detail,
      record,
      property: {
        ...property,
        reviewCase: { id: reviewCase.id, version: detail.workspace.caseVersion }
      }
    }
  }
  function publish(
    property: {
      id: string
      version: number
      reviewCase?: { id: string; version: number }
    },
    headers = publisher
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/operations/properties/${property.id}/publication`,
      headers,
      payload: {
        action: 'PUBLISH',
        version: property.version,
        reviewCase: property.reviewCase
      }
    })
  }
  async function state(propertyId: string, caseId: string) {
    return {
      property: await app.prisma.property.findUniqueOrThrow({
        where: { id: propertyId },
        include: { auctions: true }
      }),
      reviewCase: await app.prisma.reviewCase.findUniqueOrThrow({
        where: { id: caseId },
        include: { candidates: true }
      }),
      audits: await app.prisma.auditEvent.count({
        where: { targetId: { in: [propertyId, caseId] } }
      })
    }
  }
  it.each([false, true])(
    'publishes a verified pair, including manual auction=%s, with one action',
    async (manual) => {
      const { property, detail } = await accepted({ manual })
      expect(property.status).toBe('DRAFT')
      const catalogue = expectSuccessEnvelope(
        await app.inject({
          method: 'GET',
          url: `/api/v1/operations/properties/${property.publicId}`,
          headers: publisher
        }),
        200
      ).data as {
        publicationReviewCase: unknown
        publicationAuction?: {
          auctionId: string
          reference: string
          startsAt: string
        }
      }
      expect(catalogue.publicationReviewCase).toEqual(property.reviewCase)
      const auction = await app.prisma.auction.findFirstOrThrow({
        where: { propertyId: property.id }
      })
      expect(catalogue.publicationAuction).toMatchObject({
        auctionId: auction.id,
        startsAt: auction.auctionStartsAt!.toISOString()
      })
      const auctionDetail = expectSuccessEnvelope(
        await app.inject({
          method: 'GET',
          url: `/api/v1/operations/auctions/${auction.publicId}`,
          headers: admin
        }),
        200
      ).data as { publicationReviewCase: unknown }
      expect(auctionDetail.publicationReviewCase).toEqual(property.reviewCase)
      const result = expectSuccessEnvelope(await publish(property), 200)
        .data as { status: string; version: number }
      expect(result.status).toBe('ACTIVE')
      expect(result.version).toBe(property.version + 1)
      const audit = await app.prisma.auditEvent.findFirstOrThrow({
        where: { targetId: property.id, action: 'PROPERTY_PUBLISHED' }
      })
      expect(audit.afterData).toMatchObject({
        reviewCaseId: detail.reviewCase.id,
        publicationPair: { cycle: 1 }
      })
      const again = expectSuccessEnvelope(await publish(property), 200).data
      expect(again).toEqual(result)
      expect(
        await app.prisma.auditEvent.count({
          where: { targetId: property.id, action: 'PROPERTY_PUBLISHED' }
        })
      ).toBe(1)
    }
  )
  it.each(['PROPERTY', 'AUCTION'] as const)(
    'refuses publication when %s is not approved',
    async (kind) => {
      const { property, detail } = await accepted()
      await subjectStore(app.prisma).updateMany({
        where: { reviewCaseId: detail.reviewCase.id, kind },
        data: { status: 'PENDING' }
      })
      const before = await state(property.id, detail.reviewCase.id)
      expectErrorEnvelope(
        await publish(property),
        409,
        'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
      )
      expect(await state(property.id, detail.reviewCase.id)).toEqual(before)
    }
  )
  it.each([
    'snapshot',
    'signoff',
    'binding',
    'property',
    'auction',
    'link'
  ] as const)('refuses stale or missing %s evidence', async (change) => {
    const { property, detail } = await accepted()
    const caseId = detail.reviewCase.id
    const { approvalRecord } = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: caseId }
    })
    const links = approvalRecord as {
      auctionId: string
      sourceListingId: string
    }
    if (change === 'snapshot')
      await subjectStore(app.prisma).updateMany({
        where: { reviewCaseId: caseId, kind: 'PROPERTY' },
        data: { snapshotData: { data: { title: 'unreviewed' } } }
      })
    if (change === 'signoff')
      await app.prisma.approvalSignoff.deleteMany({
        where: {
          stepId: {
            in: detail.workspace.signoffs.current.map((item) => item.id)
          }
        }
      })
    if (change === 'binding')
      await app.prisma.reviewCase.update({
        where: { id: caseId },
        data: {
          approvalRecord: {
            auctionId: links.auctionId,
            sourceListingId: links.sourceListingId,
            propertyId: property.id
          }
        }
      })
    if (change === 'property')
      await app.prisma.property.update({
        where: { id: property.id },
        data: { title: 'Changed without review' }
      })
    if (change === 'auction')
      await app.prisma.auction.update({
        where: { id: links.auctionId },
        data: { reservePrice: '999' }
      })
    if (change === 'link')
      await app.prisma.reviewCase.update({
        where: { id: caseId },
        data: {
          approvalRecord: {
            ...(approvalRecord as Prisma.JsonObject),
            auctionId: randomUUID()
          }
        }
      })
    expectErrorEnvelope(
      await publish(property),
      409,
      'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
    )
    expect(
      (
        await app.prisma.property.findUniqueOrThrow({
          where: { id: property.id }
        })
      ).status
    ).toBe('DRAFT')
  })
  it('does not permit the steward to publish', async () => {
    const { property } = await accepted()
    expectErrorEnvelope(await publish(property, steward), 403, 'FORBIDDEN')
  })
  it.each(['missing', 'version', 'identity'] as const)(
    'rejects %s publication review context without writes',
    async (change) => {
      const first = await accepted()
      expectSuccessEnvelope(await publish(first.property), 200)
      const record = structuredClone(first.record)
      record.property.title = 'New reviewed update'
      const update = await accepted({ record, propertyId: first.property.id })
      const reviewCase =
        change === 'missing'
          ? undefined
          : {
              ...update.property.reviewCase,
              ...(change === 'version'
                ? { version: update.property.reviewCase.version - 1 }
                : { id: randomUUID() })
            }
      const before = await state(first.property.id, update.detail.reviewCase.id)
      expectErrorEnvelope(
        await publish({ ...update.property, reviewCase }),
        409,
        'REVIEW_CASE_PUBLICATION_CONTEXT_CONFLICT'
      )
      expect(
        await state(first.property.id, update.detail.reviewCase.id)
      ).toEqual(before)
    }
  )
  it('does not treat a missing paired ledger as legacy approval', async () => {
    const { property, detail } = await accepted()
    await subjectStore(app.prisma).deleteMany({
      where: { reviewCaseId: detail.reviewCase.id }
    })
    expectErrorEnvelope(
      await publish(property),
      409,
      'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
    )
  })
  it('refuses publication after the configured sign-off owners change', async () => {
    const { property } = await accepted()
    const group = await app.prisma.approverGroup.findFirstOrThrow()
    await app.prisma.approverGroup.update({
      where: { id: group.id },
      data: { level: group.level + 10 }
    })
    try {
      expectErrorEnvelope(
        await publish(property),
        409,
        'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
      )
    } finally {
      await app.prisma.approverGroup.update({
        where: { id: group.id },
        data: { level: group.level }
      })
    }
  })
  it('unpublishes and republishes the same verified pair without new approval', async () => {
    const { property } = await accepted()
    const published = expectSuccessEnvelope(await publish(property), 200)
      .data as { version: number }
    const unpublished = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/operations/properties/${property.id}/publication`,
        headers: publisher,
        payload: {
          action: 'UNPUBLISH',
          version: published.version,
          reasonCode: 'OPERATOR_DECISION'
        }
      }),
      200
    ).data as { version: number; status: string }
    expect(unpublished.status).toBe('DRAFT')
    expectSuccessEnvelope(
      await publish({ ...property, version: unpublished.version }),
      200
    )
  })
  it('refuses to publish a paired cycle whose subjects and pair binding are missing', async () => {
    const { property, detail } = await accepted()
    const { approvalRecord } = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: detail.reviewCase.id }
    })
    const { publicationPair: _pair, ...withoutPair } =
      approvalRecord as Prisma.JsonObject
    await app.prisma.reviewCase.update({
      where: { id: detail.reviewCase.id },
      data: { approvalState: Prisma.DbNull, approvalRecord: withoutPair }
    })
    expectErrorEnvelope(
      await publish(property),
      409,
      'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
    )
  })
  it.each([false, true])(
    'validates retained approval provenance; missing=%s',
    async (missing) => {
      const first = await accepted()
      expectSuccessEnvelope(await publish(first.property), 200)
      const update = await accepted({
        record: first.record,
        propertyId: first.property.id
      })
      expect(update.detail.workspace.subjects.property.approvalRetained).toBe(
        true
      )
      expect(update.detail.workspace.subjects.auction.approvalRetained).toBe(
        true
      )
      if (missing) {
        await app.prisma.retainedApproval.deleteMany({
          where: { reviewCaseId: update.detail.reviewCase.id }
        })
        const before = await state(
          first.property.id,
          update.detail.reviewCase.id
        )
        expectErrorEnvelope(
          await publish(update.property),
          409,
          'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
        )
        expect(
          await state(first.property.id, update.detail.reviewCase.id)
        ).toEqual(before)
      } else expectSuccessEnvelope(await publish(update.property), 200)
    }
  )
  it('keeps the previous published pair intact when a waiting subject loses approval', async () => {
    const first = await accepted()
    expectSuccessEnvelope(await publish(first.property), 200)
    const record = structuredClone(first.record)
    record.property.title = 'Not publishable anymore'
    const update = await accepted({ record, propertyId: first.property.id })
    await subjectStore(app.prisma).updateMany({
      where: { reviewCaseId: update.detail.reviewCase.id, kind: 'AUCTION' },
      data: { status: 'PENDING' }
    })
    const before = await state(first.property.id, update.detail.reviewCase.id)
    expectErrorEnvelope(
      await publish(update.property),
      409,
      'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
    )
    expect(await state(first.property.id, update.detail.reviewCase.id)).toEqual(
      before
    )
    expect(before.property.status).toBe('ACTIVE')
    expect(before.property.title).toBe(first.property.title)
  })
  it('rejects stale versions and safely serializes duplicate publish requests', async () => {
    const { property } = await accepted()
    expectErrorEnvelope(
      await publish({ ...property, version: property.version + 5 }),
      409,
      'VERSION_CONFLICT'
    )
    const responses = await Promise.all([publish(property), publish(property)])
    responses.forEach((response) => expectSuccessEnvelope(response, 200))
    expect(
      await app.prisma.auditEvent.count({
        where: { targetId: property.id, action: 'PROPERTY_PUBLISHED' }
      })
    ).toBe(1)
  })
  it('applies an approved live update and publishes its pair together', async () => {
    const first = await accepted()
    expectSuccessEnvelope(await publish(first.property), 200)
    const record = structuredClone(first.record)
    record.property.title = 'Approved update title'
    const update = await accepted({ record, propertyId: first.property.id })
    expect(update.property.title).not.toBe(record.property.title)
    expect(update.detail.reviewCase.awaitingPublish).toBe(true)
    const result = expectSuccessEnvelope(await publish(update.property), 200)
      .data as { status: string; publicSnapshotVersion: number }
    expect(result.status).toBe('ACTIVE')
    expect(result.publicSnapshotVersion).toBeGreaterThan(
      update.property.publicSnapshotVersion
    )
    const after = await state(first.property.id, update.detail.reviewCase.id)
    expect(after.property.title).toBe(record.property.title)
    expect(after.reviewCase.status).toBe('APPROVED')
    expect(after.property.auctions).toHaveLength(1)
  })
  it('keeps the first publication date and event when a live update goes out', async () => {
    const first = await accepted()
    expectSuccessEnvelope(await publish(first.property), 200)
    const firstPublished = await app.prisma.property.findUniqueOrThrow({
      where: { id: first.property.id },
      select: { publishedAt: true, publishedById: true }
    })
    const record = structuredClone(first.record)
    record.property.title = 'Live update title'
    const update = await accepted({ record, propertyId: first.property.id })
    expectSuccessEnvelope(await publish(update.property), 200)
    expect(
      await app.prisma.property.findUniqueOrThrow({
        where: { id: first.property.id },
        select: { publishedAt: true, publishedById: true }
      })
    ).toEqual(firstPublished)
    const actions = await app.prisma.auditEvent.findMany({
      where: {
        targetId: first.property.id,
        action: { in: ['PROPERTY_PUBLISHED', 'PROPERTY_UPDATE_PUBLISHED'] }
      },
      select: { action: true }
    })
    expect(actions.map((item) => item.action).sort()).toEqual([
      'PROPERTY_PUBLISHED',
      'PROPERTY_UPDATE_PUBLISHED'
    ])
  })
  it('rolls back materialization and case closure if publication fails', async () => {
    const first = await accepted()
    expectSuccessEnvelope(await publish(first.property), 200)
    const record = structuredClone(first.record)
    record.property.title = 'Must not leak on failure'
    const update = await accepted({ record, propertyId: first.property.id })
    const before = await state(first.property.id, update.detail.reviewCase.id)
    const spy = vi
      .spyOn(propertyDao, 'updatePropertyByIdVersionStatuses')
      .mockRejectedValueOnce(new Error('publication unavailable'))
    try {
      expectErrorEnvelope(
        await publish(update.property),
        500,
        'INTERNAL_SERVER_ERROR'
      )
    } finally {
      spy.mockRestore()
    }
    expect(await state(first.property.id, update.detail.reviewCase.id)).toEqual(
      before
    )
    expectSuccessEnvelope(await publish(update.property), 200)
  })
})
