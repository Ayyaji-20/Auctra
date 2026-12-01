import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { loginAsGroup } from '../helpers/rbac'
import { getAdminUserId } from '../helpers/testDatabase'
import { isPropertyPublic } from '../../src/modules/operations/properties/propertyLifecycle.service'
import {
  getBaanknetSourceId,
  seedPublishableProperty
} from '../helpers/cataloguePersistence'
import type { PropertyPublicationOut } from '../../src/interfaces/publication.interface'

function publicationUrl(propertyId: string): string {
  return `/api/v1/operations/properties/${propertyId}/publication`
}

function archiveUrl(propertyId: string): string {
  return `/api/v1/operations/properties/${propertyId}/archive`
}

describe('operations property publication', () => {
  let app!: TestApp
  let adminId!: string
  let publisherAuth!: Record<string, string>
  let opsAuth!: Record<string, string>
  let sourceId!: string
  let legalGroupId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
    opsAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    sourceId = await getBaanknetSourceId(app.prisma)

    // Approval steps reference UserGroup directly.
    // ApproverGroup stores the required approval configuration.
    const legalGroup = await app.prisma.userGroup.upsert({
      where: { code: 'LEGAL' },
      update: {},
      create: {
        code: 'LEGAL',
        name: 'Legal'
      }
    })

    await app.prisma.approverGroup.upsert({
      where: { groupId: legalGroup.id },
      update: {
        required: true,
        level: 1
      },
      create: {
        groupId: legalGroup.id,
        level: 1,
        required: true
      }
    })

    legalGroupId = legalGroup.id
  })

  afterAll(async () => {
    await app.close()
  })

  async function seedReadyProperty() {
    return seedPublishableProperty(app.prisma, adminId, { sourceId })
  }

  async function publicThumbnailId(publicId: string) {
    const body = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/properties/${publicId}`
      }),
      200
    )
    return (
      (body.data as { thumbnail: { publicId: string } | null }).thumbnail
        ?.publicId ?? null
    )
  }

  it('publishes while an update case for the property is still open', async () => {
    const seeded = await seedReadyProperty()

    // Create a ReviewCase with a pending approval step.
    await app.prisma.reviewCase.create({
      data: {
        canonicalPropertyId: seeded.property.id,
        reviewSubjectKey: seeded.property.id,
        caseType: 'CREATE',
        catalogueActionIntent: 'CREATE',
        approvalCycle: 1,
        status: 'OPEN',
        approvalSteps: {
          create: [
            {
              cycle: 1,
              level: 1,
              status: 'PENDING',
              groupId: legalGroupId
            }
          ]
        }
      }
    })

    const response = await app.inject({
      method: 'POST',
      url: publicationUrl(seeded.property.id),
      headers: {
        'content-type': 'application/json',
        ...publisherAuth
      },
      payload: { action: 'PUBLISH', version: seeded.property.version }
    })

    expectSuccessEnvelope(response, 200)
    expect(await isPropertyPublic(app.prisma, seeded.property.id)).toBe(true)
  })

  it('publishes an approved property with fully approved workflow and makes it publicly visible', async () => {
    const seeded = await seedReadyProperty()

    // Create a ReviewCase with all approved steps.
    await app.prisma.reviewCase.create({
      data: {
        canonicalPropertyId: seeded.property.id,
        reviewSubjectKey: seeded.property.id,
        caseType: 'CREATE',
        catalogueActionIntent: 'CREATE',
        approvalCycle: 1,
        status: 'APPROVED',
        approvalSteps: {
          create: [
            {
              cycle: 1,
              level: 1,
              status: 'APPROVED',
              groupId: legalGroupId
            }
          ]
        }
      }
    })

    const response = await app.inject({
      method: 'POST',
      url: publicationUrl(seeded.property.id),
      headers: {
        'content-type': 'application/json',
        ...publisherAuth
      },
      payload: { action: 'PUBLISH', version: seeded.property.version }
    })

    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as PropertyPublicationOut

    expect(data.publicId).toBe(seeded.property.publicId)
    expect(data.status).toBe('ACTIVE')
    expect(data.version).toBe(seeded.property.version + 1)
    expect(await isPropertyPublic(app.prisma, seeded.property.id)).toBe(true)
  })

  it('publishes a property with no workflow (fallback behavior)', async () => {
    const seeded = await seedReadyProperty()

    const response = await app.inject({
      method: 'POST',
      url: publicationUrl(seeded.property.id),
      headers: {
        'content-type': 'application/json',
        ...publisherAuth
      },
      payload: { action: 'PUBLISH', version: seeded.property.version }
    })

    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as PropertyPublicationOut

    expect(data.publicId).toBe(seeded.property.publicId)
    expect(data.status).toBe('ACTIVE')
    expect(data.version).toBe(seeded.property.version + 1)
    expect(await isPropertyPublic(app.prisma, seeded.property.id)).toBe(true)
  })

  it('replays an exact publish request', async () => {
    const seeded = await seedReadyProperty()
    const payload = { action: 'PUBLISH', version: seeded.property.version }

    const first = await app.inject({
      method: 'POST',
      url: publicationUrl(seeded.property.id),
      headers: {
        'content-type': 'application/json',
        ...publisherAuth
      },
      payload
    })

    const firstBody = expectSuccessEnvelope(first, 200)
      .data as PropertyPublicationOut

    const second = await app.inject({
      method: 'POST',
      url: publicationUrl(seeded.property.id),
      headers: {
        'content-type': 'application/json',
        ...publisherAuth
      },
      payload
    })

    const secondBody = expectSuccessEnvelope(second, 200)
      .data as PropertyPublicationOut

    expect(secondBody.version).toBe(firstBody.version)
    expect(secondBody.status).toBe('ACTIVE')
  })

  it('unpublishes and hides the property immediately', async () => {
    const seeded = await seedReadyProperty()

    const published = await app.inject({
      method: 'POST',
      url: publicationUrl(seeded.property.id),
      headers: {
        'content-type': 'application/json',
        ...publisherAuth
      },
      payload: { action: 'PUBLISH', version: seeded.property.version }
    })

    const publishedBody = expectSuccessEnvelope(published, 200)
      .data as PropertyPublicationOut

    const unpublished = await app.inject({
      method: 'POST',
      url: publicationUrl(seeded.property.id),
      headers: {
        'content-type': 'application/json',
        ...publisherAuth
      },
      payload: {
        action: 'UNPUBLISH',
        version: publishedBody.version,
        reasonCode: 'OPERATOR_DECISION',
        reasonNote: 'Hold for legal review'
      }
    })

    const unpublishedBody = expectSuccessEnvelope(unpublished, 200)
      .data as PropertyPublicationOut

    expect(unpublishedBody.status).toBe('DRAFT')
    expect(unpublishedBody.reason).toBe('OPERATOR_DECISION')
    expect(await isPropertyPublic(app.prisma, seeded.property.id)).toBe(false)
  })

  it('republishes after unpublish', async () => {
    const seeded = await seedReadyProperty()

    const published = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: publicationUrl(seeded.property.id),
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: { action: 'PUBLISH', version: seeded.property.version }
      }),
      200
    ).data as PropertyPublicationOut

    const unpublished = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: publicationUrl(seeded.property.id),
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: {
          action: 'UNPUBLISH',
          version: published.version,
          reasonCode: 'WITHDRAWN'
        }
      }),
      200
    ).data as PropertyPublicationOut

    const republished = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: publicationUrl(seeded.property.id),
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: { action: 'PUBLISH', version: unpublished.version }
      }),
      200
    ).data as PropertyPublicationOut

    expect(republished.status).toBe('ACTIVE')
    expect(await isPropertyPublic(app.prisma, seeded.property.id)).toBe(true)
  })

  it('shows a newly approved public photo as the thumbnail of an active property', async () => {
    const seeded = await seedReadyProperty()

    const published = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: publicationUrl(seeded.property.id),
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: { action: 'PUBLISH', version: seeded.property.version }
      }),
      200
    ).data as PropertyPublicationOut

    expect(await publicThumbnailId(seeded.property.publicId)).toBeNull()

    const marker = crypto.randomUUID()

    const photo = await app.prisma.propertyDocument.create({
      data: {
        propertyId: seeded.property.id,
        documentType: 'PHOTO',
        originalFilename: 'front.jpg',
        mimeType: 'image/jpeg',
        byteSize: 96,
        checksumSha256: '2'.repeat(64),
        storageBucket: 'auctra-storage',
        storageKey: `test/${marker}/front.jpg`,
        isPrimary: true,
        createdById: adminId,
        updatedById: adminId
      }
    })

    expectSuccessEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/property-documents/${photo.id}/review`,
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: { decision: 'APPROVE', version: 1, isPublic: true }
      }),
      200
    )

    expect(published.status).toBe('ACTIVE')

    expect(await publicThumbnailId(seeded.property.publicId)).toBe(
      photo.publicId
    )
  })

  it('denies publish without property:publish', async () => {
    const seeded = await seedReadyProperty()

    expectErrorEnvelope(
      await app.inject({
        method: 'POST',
        url: publicationUrl(seeded.property.id),
        headers: {
          'content-type': 'application/json',
          ...opsAuth
        },
        payload: { action: 'PUBLISH', version: seeded.property.version }
      }),
      403,
      'FORBIDDEN'
    )
  })

  it('rejects a property missing a public title', async () => {
    const seeded = await seedPublishableProperty(app.prisma, adminId, {
      sourceId,
      title: null
    })

    expectErrorEnvelope(
      await app.inject({
        method: 'POST',
        url: publicationUrl(seeded.property.id),
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: { action: 'PUBLISH', version: seeded.property.version }
      }),
      422,
      'PROPERTY_NOT_PUBLISHABLE'
    )
  })

  it('returns VERSION_CONFLICT for a stale publish version', async () => {
    const seeded = await seedReadyProperty()

    expectErrorEnvelope(
      await app.inject({
        method: 'POST',
        url: publicationUrl(seeded.property.id),
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: { action: 'PUBLISH', version: seeded.property.version + 1 }
      }),
      409,
      'VERSION_CONFLICT'
    )
  })

  it('returns VERSION_CONFLICT when republishing with a stale version', async () => {
    const seeded = await seedReadyProperty()

    await app.inject({
      method: 'POST',
      url: publicationUrl(seeded.property.id),
      headers: {
        'content-type': 'application/json',
        ...publisherAuth
      },
      payload: { action: 'PUBLISH', version: seeded.property.version }
    })

    expectErrorEnvelope(
      await app.inject({
        method: 'POST',
        url: publicationUrl(seeded.property.id),
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: { action: 'PUBLISH', version: seeded.property.version + 7 }
      }),
      409,
      'VERSION_CONFLICT'
    )
  })

  it('archives a live property and hides it', async () => {
    const seeded = await seedReadyProperty()

    const published = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: publicationUrl(seeded.property.id),
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: { action: 'PUBLISH', version: seeded.property.version }
      }),
      200
    ).data as PropertyPublicationOut

    const archived = expectSuccessEnvelope(
      await app.inject({
        method: 'PATCH',
        url: archiveUrl(seeded.property.id),
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: {
          version: published.version,
          reason: 'Withdrawn from catalogue'
        }
      }),
      200
    ).data as {
      status: string
      version: number
      archiveReason: string
    }

    expect(archived.status).toBe('ARCHIVED')
    expect(archived.archiveReason).toBe('Withdrawn from catalogue')
    expect(await isPropertyPublic(app.prisma, seeded.property.id)).toBe(false)

    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/public/properties/${seeded.property.publicId}`
      }),
      404,
      'PROPERTY_NOT_FOUND'
    )

    expectErrorEnvelope(
      await app.inject({
        method: 'POST',
        url: publicationUrl(seeded.property.id),
        headers: {
          'content-type': 'application/json',
          ...publisherAuth
        },
        payload: { action: 'PUBLISH', version: archived.version }
      }),
      422,
      'PROPERTY_NOT_PUBLISHABLE'
    )
  })

  it('denies archive without property:publish', async () => {
    const seeded = await seedReadyProperty()

    expectErrorEnvelope(
      await app.inject({
        method: 'PATCH',
        url: archiveUrl(seeded.property.id),
        headers: {
          'content-type': 'application/json',
          ...opsAuth
        },
        payload: { version: seeded.property.version, reason: 'No' }
      }),
      403,
      'FORBIDDEN'
    )
  })
})
