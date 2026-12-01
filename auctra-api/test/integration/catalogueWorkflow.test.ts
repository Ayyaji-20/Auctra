import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import {
  createTestAuction,
  createTestProperty,
  createTestSourceListing,
  getBaanknetSourceId
} from '../helpers/cataloguePersistence'
import { getAdminUserId } from '../helpers/testDatabase'
import { createPendingWorkspaceCase } from '../helpers/approvalWorkspace'
import { loginAsGroup } from '../helpers/rbac'
import {
  listCatalogueWorkflow,
  getCatalogueWorkflowSummary
} from '../../src/modules/operations/catalogue/catalogueWorkflow.service'
import { reindexCatalogueWorkflow } from '../../src/modules/operations/catalogue/catalogueWorkflowIndex'

describe('catalogue workflow counts', () => {
  let app!: TestApp
  let adminId!: string
  let sourceId!: string
  let stewardAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    sourceId = await getBaanknetSourceId(app.prisma)
    stewardAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
  })

  afterAll(async () => {
    await app.close()
  })

  it('serves workflow URLs as static routes with matching summary counts', async () => {
    const headers = await loginAsGroup(app, 'SUPER_ADMIN')
    for (const section of ['properties', 'auctions']) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/operations/${section}/workflow?desk=all&sort=updatedAt`,
        headers
      })
      expect(response.statusCode, response.payload).toBe(200)
      const list = response.json().data
      expect(Array.isArray(list.items)).toBe(true)
      expect(list.offset).toBe(0)
      const summary = await app.inject({
        method: 'GET',
        url: `/api/v1/operations/${section}/summary?workflow=true`,
        headers
      })
      expect(summary.statusCode, summary.payload).toBe(200)
      const { counts } = summary.json().data
      expect(list.total).toBe(counts.all)
      expect(counts.all).toBe(
        counts.awaiting +
          counts.ready +
          counts.published +
          counts.unpublished +
          counts.archived +
          counts.rejected
      )
    }
  })

  it('counts each property and auction in exactly one backend workflow bucket', async () => {
    const marker = `workflow-${randomUUID()}`
    await createTestProperty(app.prisma, adminId, {
      title: `${marker}-draft`
    })
    const published = await createTestProperty(app.prisma, adminId, {
      title: `${marker}-published`,
      status: 'ACTIVE'
    })
    const unpublished = await createTestProperty(app.prisma, adminId, {
      title: `${marker}-unpublished`,
      unpublishedAt: new Date('2026-10-01T00:00:00Z')
    })
    const archived = await createTestProperty(app.prisma, adminId, {
      title: `${marker}-archived`,
      status: 'ARCHIVED'
    })

    const publishedListing = await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: published.id,
      sourceId
    })
    const unpublishedListing = await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: unpublished.id,
      sourceId
    })
    await createTestAuction(
      app.prisma,
      { propertyId: published.id, sourceListingId: publishedListing.id },
      { status: 'SCHEDULED', bankName: 'Workflow Bank' }
    )
    await createTestAuction(
      app.prisma,
      { propertyId: unpublished.id, sourceListingId: unpublishedListing.id },
      { status: 'CLOSED', bankName: 'Workflow Bank' }
    )

    // Rows were written straight to the database, so rebuild the index.
    await reindexCatalogueWorkflow(app.prisma, app.elasticsearch)
    const propertySummary = await getCatalogueWorkflowSummary(
      app.elasticsearch,
      'PROPERTY',
      { q: marker },
      false
    )
    const auctionSummary = await getCatalogueWorkflowSummary(
      app.elasticsearch,
      'AUCTION',
      { q: marker },
      false
    )
    const sumBuckets = (counts: typeof propertySummary.counts) =>
      counts.awaiting +
      counts.ready +
      counts.published +
      counts.unpublished +
      counts.archived +
      counts.rejected

    expect(propertySummary.counts.all).toBe(4)
    expect(sumBuckets(propertySummary.counts)).toBe(propertySummary.counts.all)
    expect(auctionSummary.counts.all).toBe(2)
    expect(sumBuckets(auctionSummary.counts)).toBe(auctionSummary.counts.all)
    expect(propertySummary.counts).toMatchObject({
      ready: 1,
      published: 1,
      unpublished: 1,
      archived: 1
    })
    expect(auctionSummary.counts).toMatchObject({
      published: 1,
      unpublished: 1
    })

    const scheduled = await listCatalogueWorkflow(
      app.elasticsearch,
      'AUCTION',
      { q: marker, status: 'SCHEDULED' },
      false,
      { limit: 10 }
    )
    expect(scheduled.total).toBe(1)
    expect(scheduled.items).toHaveLength(1)
    expect(scheduled.items[0].status).toBe('SCHEDULED')
    expect(scheduled.facets.statuses).toEqual([
      'DRAFT',
      'SCHEDULED',
      'OPEN',
      'CLOSED',
      'CANCELLED'
    ])

    const firstPage = await listCatalogueWorkflow(
      app.elasticsearch,
      'PROPERTY',
      { q: marker },
      false,
      { limit: 2 }
    )
    const secondPage = await listCatalogueWorkflow(
      app.elasticsearch,
      'PROPERTY',
      { q: marker },
      false,
      { limit: 2, cursor: firstPage.nextCursor ?? undefined }
    )
    expect(firstPage.items).toHaveLength(2)
    expect(firstPage.nextCursor).toBeTruthy()
    expect(secondPage.items).toHaveLength(2)
    expect(firstPage.offset).toBe(0)
    expect(secondPage.offset).toBe(2)
    expect(
      new Set([...firstPage.items, ...secondPage.items].map((item) => item.id))
        .size
    ).toBe(4)
    expect(secondPage.total).toBe(firstPage.total)
    const beforePropertySummary = await getCatalogueWorkflowSummary(
      app.elasticsearch,
      'PROPERTY',
      {},
      true
    )
    const beforeAuctionSummary = await getCatalogueWorkflowSummary(
      app.elasticsearch,
      'AUCTION',
      {},
      true
    )
    await createPendingWorkspaceCase(app, stewardAuth)
    const afterPropertySummary = await getCatalogueWorkflowSummary(
      app.elasticsearch,
      'PROPERTY',
      {},
      true
    )
    const afterAuctionSummary = await getCatalogueWorkflowSummary(
      app.elasticsearch,
      'AUCTION',
      {},
      true
    )
    expect(afterPropertySummary.counts.all).toBe(
      beforePropertySummary.counts.all + 1
    )
    expect(afterPropertySummary.counts.awaiting).toBe(
      beforePropertySummary.counts.awaiting + 1
    )
    expect(afterAuctionSummary.counts.all).toBe(
      beforeAuctionSummary.counts.all + 1
    )
    expect(afterAuctionSummary.counts.awaiting).toBe(
      beforeAuctionSummary.counts.awaiting + 1
    )
    expect(sumBuckets(afterPropertySummary.counts)).toBe(
      afterPropertySummary.counts.all
    )
    expect(sumBuckets(afterAuctionSummary.counts)).toBe(
      afterAuctionSummary.counts.all
    )
  })
  it('reports the same visibility and current auction as the public detail endpoint', async () => {
    const marker = 'visibility-' + randomUUID()
    const published = await createTestProperty(app.prisma, adminId, {
      title: marker + '-published',
      status: 'ACTIVE'
    })
    const unpublished = await createTestProperty(app.prisma, adminId, {
      title: marker + '-unpublished'
    })
    const noAuction = await createTestProperty(app.prisma, adminId, {
      title: marker + '-no-auction',
      status: 'ACTIVE'
    })
    const archived = await createTestProperty(app.prisma, adminId, {
      title: marker + '-archived',
      status: 'ARCHIVED'
    })
    const listing = await createTestSourceListing(app.prisma, {
      adminId,
      propertyId: published.id,
      sourceId
    })
    const older = await createTestAuction(
      app.prisma,
      { propertyId: published.id, sourceListingId: listing.id },
      { status: 'CLOSED', auctionStartsAt: new Date('2026-09-01T00:00:00Z') }
    )
    const current = await createTestAuction(
      app.prisma,
      { propertyId: published.id, sourceListingId: listing.id },
      {
        status: 'SCHEDULED',
        auctionStartsAt: new Date('2026-10-01T00:00:00Z'),
        auctionEndsAt: new Date('2026-10-02T00:00:00Z')
      }
    )
    const cancelled = await createTestAuction(
      app.prisma,
      { propertyId: published.id, sourceListingId: listing.id },
      {
        status: 'CANCELLED',
        auctionStartsAt: new Date('2026-11-01T00:00:00Z'),
        auctionEndsAt: new Date('2026-11-02T00:00:00Z')
      }
    )
    for (const property of [unpublished, archived]) {
      const sourceListing = await createTestSourceListing(app.prisma, {
        adminId,
        propertyId: property.id,
        sourceId
      })
      await createTestAuction(
        app.prisma,
        { propertyId: property.id, sourceListingId: sourceListing.id },
        { status: 'SCHEDULED' }
      )
    }
    await reindexCatalogueWorkflow(app.prisma, app.elasticsearch)
    const properties = await listCatalogueWorkflow(
      app.elasticsearch,
      'PROPERTY',
      { q: marker },
      false,
      { limit: 20 }
    )
    const auctions = await listCatalogueWorkflow(
      app.elasticsearch,
      'AUCTION',
      { q: marker },
      false,
      { limit: 20 }
    )
    expect(
      properties.items.find((row) => row.id === published.id)?.websiteVisibility
    ).toBe('VISIBLE')
    for (const property of [unpublished, noAuction, archived]) {
      expect(
        properties.items.find((row) => row.id === property.id)
          ?.websiteVisibility
      ).toBe('HIDDEN')
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/public/properties/' + property.publicId
      })
      expect(response.statusCode, response.payload).toBe(404)
    }
    expect(
      auctions.items.find((row) => row.id === current.id)?.websiteVisibility
    ).toBe('VISIBLE')
    for (const auction of [older, cancelled]) {
      expect(
        auctions.items.find((row) => row.id === auction.id)?.websiteVisibility
      ).toBe('HIDDEN')
    }
    expect(
      auctions.items.filter((row) => row.websiteVisibility === 'VISIBLE')
    ).toHaveLength(1)
    const publicResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/public/properties/' + published.publicId
    })
    expect(publicResponse.statusCode, publicResponse.payload).toBe(200)
    expect(publicResponse.json().data.auction.publicId).toBe(current.publicId)
  })
})
