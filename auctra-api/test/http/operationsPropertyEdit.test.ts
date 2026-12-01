import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { loginAsGroup } from '../helpers/rbac'
import { getAdminUserId } from '../helpers/testDatabase'
import {
  getBaanknetSourceId,
  seedPublishableProperty
} from '../helpers/cataloguePersistence'
import {
  candidateFromRecord,
  createBatchData,
  createTestCrawlRun,
  sampleRecordFromFixture
} from '../helpers/ingestionPersistence'

describe('direct edit of unpublished properties', () => {
  let app!: TestApp
  let publisherAuth!: Record<string, string>
  let adminId!: string
  let sourceId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    sourceId = await getBaanknetSourceId(app.prisma)
    publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
  })

  afterAll(async () => {
    await app.close()
  })

  async function seedDraftProperty(withApprovedCandidate: boolean) {
    const { property, listing } = await seedPublishableProperty(
      app.prisma,
      adminId,
      {
        sourceId,
        title: `Edit test ${randomUUID().slice(0, 8)}`
      }
    )
    if (withApprovedCandidate) {
      const run = await createTestCrawlRun(app.prisma)
      await app.prisma.ingestionBatch.create({
        data: {
          ...createBatchData(run.id),
          candidates: {
            create: [
              {
                ...candidateFromRecord(sampleRecordFromFixture()),
                status: 'APPROVED',
                linkedPropertyId: property.id,
                linkedSourceListingId: listing.id
              }
            ]
          }
        }
      })
    }
    return property
  }

  const editUrl = (publicId: string) =>
    `/api/v1/operations/properties/${publicId}/edit`
  const draftUrl = (publicId: string) =>
    `/api/v1/operations/properties/${publicId}/draft`

  it('returns 404 for an unknown property', async () => {
    const unknown = randomUUID()
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: draftUrl(unknown),
        headers: publisherAuth
      }),
      404,
      'PROPERTY_NOT_FOUND'
    )
    expectErrorEnvelope(
      await app.inject({
        method: 'PATCH',
        url: editUrl(unknown),
        headers: publisherAuth,
        payload: {
          version: 1,
          reasonCode: 'DATA_FIX',
          corrections: { property: { title: 'x' } }
        }
      }),
      404,
      'PROPERTY_NOT_FOUND'
    )
  })

  it('needs an approved candidate as the base record', async () => {
    const property = await seedDraftProperty(false)
    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: draftUrl(property.publicId),
        headers: publisherAuth
      }),
      404,
      'MISSING_DRAFT'
    )
    expectErrorEnvelope(
      await app.inject({
        method: 'PATCH',
        url: editUrl(property.publicId),
        headers: publisherAuth,
        payload: {
          version: property.version,
          reasonCode: 'DATA_FIX',
          corrections: { property: { title: 'x' } }
        }
      }),
      409,
      'MISSING_CANDIDATE'
    )
  })

  it('rejects a stale version', async () => {
    const property = await seedDraftProperty(true)
    expectErrorEnvelope(
      await app.inject({
        method: 'PATCH',
        url: editUrl(property.publicId),
        headers: publisherAuth,
        payload: {
          version: property.version + 5,
          reasonCode: 'DATA_FIX',
          corrections: { property: { title: 'x' } }
        }
      }),
      409,
      'VERSION_CONFLICT'
    )
  })

  it('loads the draft and applies a title correction', async () => {
    const property = await seedDraftProperty(true)

    const draft = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: draftUrl(property.publicId),
        headers: publisherAuth
      }),
      200
    ) as { data: { property?: unknown } }
    expect(draft.data.property).toBeDefined()

    const newTitle = `Edited ${randomUUID().slice(0, 8)}`
    expectSuccessEnvelope(
      await app.inject({
        method: 'PATCH',
        url: editUrl(property.publicId),
        headers: publisherAuth,
        payload: {
          version: property.version,
          reasonCode: 'DATA_FIX',
          corrections: { property: { title: newTitle } }
        }
      }),
      200
    )

    const updated = await app.prisma.property.findUniqueOrThrow({
      where: { id: property.id }
    })
    expect(updated.title).toBe(newTitle)
    expect(updated.version).toBeGreaterThan(property.version)
  })

  function edit(
    property: { publicId: string },
    version: number,
    corrections: Record<string, unknown>
  ) {
    return app.inject({
      method: 'PATCH',
      url: editUrl(property.publicId),
      headers: publisherAuth,
      payload: { version, reasonCode: 'DATA_FIX', corrections }
    })
  }

  it('keeps earlier edits when a later edit changes another field', async () => {
    const property = await seedDraftProperty(true)
    const title = `Kept ${randomUUID().slice(0, 8)}`

    expectSuccessEnvelope(
      await edit(property, property.version, { property: { title } }),
      200
    )
    expectSuccessEnvelope(
      await edit(property, property.version + 1, {
        property: { description: 'Second edit' }
      }),
      200
    )

    const updated = await app.prisma.property.findUniqueOrThrow({
      where: { id: property.id }
    })
    expect(updated.title).toBe(title)
    expect(updated.description).toBe('Second edit')

    const draft = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: draftUrl(property.publicId),
        headers: publisherAuth
      }),
      200
    ) as { data: { property: { title: string; description: string } } }
    expect(draft.data.property).toMatchObject({
      title,
      description: 'Second edit'
    })
  })

  it('updates the auction of the edited listing', async () => {
    const property = await seedDraftProperty(true)
    const listingAuction = await app.prisma.auction.findFirstOrThrow({
      where: { propertyId: property.id }
    })

    expectSuccessEnvelope(
      await edit(property, property.version, {
        auction: { bankName: 'Edited Bank' }
      }),
      200
    )

    const updated = await app.prisma.auction.findUniqueOrThrow({
      where: { id: listingAuction.id }
    })
    expect(updated.bankName).toBe('Edited Bank')
  })

  it('rejects an edit that would not pass approval', async () => {
    const property = await seedDraftProperty(true)
    expectErrorEnvelope(
      await edit(property, property.version, {
        auction: { status: 'DRAFT' }
      }),
      422,
      'CANDIDATE_NOT_MATERIALIZABLE'
    )
    const unchanged = await app.prisma.property.findUniqueOrThrow({
      where: { id: property.id }
    })
    expect(unchanged.version).toBe(property.version)
  })
})
