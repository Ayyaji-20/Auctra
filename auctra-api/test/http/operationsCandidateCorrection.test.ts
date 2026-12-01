import { readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import {
  getBaanknetSourceId,
  seedApprovedListing
} from '../helpers/cataloguePersistence'
import { loginAsGroup } from '../helpers/rbac'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'
import { getAdminUserId } from '../helpers/testDatabase'
const runStartFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/run-start.valid-targeted.json'
    ),
    'utf8'
  )
)

const batchSingleFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/batch.valid-single-record.json'
    ),
    'utf8'
  )
)

const batchAllInvalidFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/batch.all-invalid-records.json'
    ),
    'utf8'
  )
)

async function startCrawlRun(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  scraper: RegisteredScraper
) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/ingestion/runs',
    headers: {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': randomUUID()
    },
    payload: {
      ...runStartFixture,
      clientRunId: randomUUID()
    }
  })
  const body = expectSuccessEnvelope(response, 201)
  return body.data as { crawlRunId: string }
}

async function submitBatch(
  app: Awaited<ReturnType<typeof buildTestApp>>,
  scraper: RegisteredScraper,
  crawlRunId: string,
  payload: {
    contractVersion: string
    batchId: string
    sequence: number
    records: unknown[]
  }
) {
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
    headers: {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': randomUUID()
    },
    payload
  })
  const body = expectSuccessEnvelope(response, 201)
  return body
}

describe('operations candidate correction (#25)', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminId!: string
  let baanknetSourceId!: string
  let scraper!: RegisteredScraper
  let opsAuth!: Record<string, string>
  let publisherAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    baanknetSourceId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetSourceId)
    opsAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
  })

  afterAll(async () => {
    await app.close()
  })

  it('denies unauthenticated and unauthorized correction', async () => {
    const candidateId = randomUUID()
    const payload = {
      version: 1,
      reasonCode: 'DATA_FIX',
      corrections: {
        property: { title: 'Updated title' }
      }
    }

    const unauth = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/candidates/${candidateId}`,
      payload
    })
    expectErrorEnvelope(unauth, 401, 'AUTHENTICATION_REQUIRED')

    const forbidden = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/candidates/${candidateId}`,
      headers: { ...publisherAuth, 'content-type': 'application/json' },
      payload
    })
    expectErrorEnvelope(forbidden, 403, 'FORBIDDEN')
  })

  it('corrects allowlisted fields on a pending review candidate', async () => {
    const sourceRecordId = `BN-CORRECT-${randomUUID().slice(0, 8)}`
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, {
      ...batchSingleFixture,
      batchId: `batch-correct-${randomUUID().slice(0, 8)}`,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${sourceRecordId}`,
          sourceRecordId
        }
      ]
    })

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' }
    })

    const beforeDetail = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates/${candidate.id}`,
      headers: opsAuth
    })
    const beforeBody = expectSuccessEnvelope(beforeDetail, 200)
    const beforeData = beforeBody.data as {
      candidate: {
        version: number
        normalized: { property?: { title?: string | null } }
        corrected: unknown
        effective: { property?: { title?: string | null } }
      }
    }

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/candidates/${candidate.id}`,
      headers: { ...opsAuth, 'content-type': 'application/json' },
      payload: {
        version: beforeData.candidate.version,
        reasonCode: 'DATA_FIX',
        reasonNote: 'Fix title for review',
        corrections: {
          property: { title: 'Operator corrected title' }
        }
      }
    })
    if (patch.statusCode === 500) {
      console.log('500 ERROR IN TEST:', patch.body)
    }
    const patchBody = expectSuccessEnvelope(patch, 200)
    const patchData = patchBody.data as {
      candidate: {
        version: number
        status: string
        normalized: { property?: { title?: string | null } }
        corrected: { property?: { title?: string } }
        effective: { property?: { title?: string } }
        validationErrors: unknown[]
      }
    }

    expect(patchData.candidate.version).toBe(beforeData.candidate.version + 1)
    expect(patchData.candidate.status).toBe('DRAFT')
    expect(patchData.candidate.normalized.property?.title).toBeNull()
    expect(patchData.candidate.corrected.property?.title).toBe(
      'Operator corrected title'
    )
    expect(patchData.candidate.effective.property?.title).toBe(
      'Operator corrected title'
    )
    expect(patchData.candidate.validationErrors).toEqual([])
    expect(patchData.candidate).not.toHaveProperty('rawData')

    const audit = await app.prisma.auditEvent.findFirst({
      where: {
        targetType: 'ingestion_candidate',
        targetId: candidate.id,
        action: 'CANDIDATE_CORRECTED'
      },
      orderBy: { createdAt: 'desc' }
    })
    expect(audit).toBeTruthy()
    expect(audit?.actorType).toBe('HUMAN')
    expect(audit?.reasonCode).toBe('DATA_FIX')
    expect(audit?.reasonNote).toBe('Fix title for review')
    const afterData = audit?.afterData as {
      fieldChanges?: Array<{ path: string }>
    }
    expect(
      afterData.fieldChanges?.some((change) => change.path === 'property.title')
    ).toBe(true)
  })

  it('moves an invalid candidate to pending review when correction becomes valid', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const batchId = `batch-invalid-fix-${randomUUID().slice(0, 8)}`
    await submitBatch(app, scraper, crawlRunId, {
      ...batchAllInvalidFixture,
      batchId
    })

    const invalidCandidate =
      await app.prisma.ingestionCandidate.findFirstOrThrow({
        where: {
          batch: { crawlRunId, batchId },
          status: 'INVALID',
          recordKey: 'BAANKNET:BN201'
        },
        include: { validationErrors: true }
      })
    expect(invalidCandidate.validationErrors.length).toBeGreaterThan(0)

    const detailBefore = await app.inject({
      method: 'GET',
      url: `/api/v1/operations/candidates/${invalidCandidate.id}`,
      headers: opsAuth
    })
    const detailBeforeBody = expectSuccessEnvelope(detailBefore, 200)
    const detailBeforeData = detailBeforeBody.data as {
      candidate: {
        effective: {
          property?: {
            propertyType?: string
            address?: { city?: string; line1?: string }
          }
        }
      }
    }
    expect(detailBeforeData.candidate.effective.property?.propertyType).toBe(
      'BOAT'
    )
    expect(detailBeforeData.candidate.effective.property?.address?.city).toBe(
      'Bengaluru'
    )

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/candidates/${invalidCandidate.id}`,
      headers: { ...opsAuth, 'content-type': 'application/json' },
      payload: {
        version: invalidCandidate.version,
        reasonCode: 'MISSING_FIELD',
        corrections: {
          property: {
            propertyType: 'OTHER'
          }
        }
      }
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      candidate: {
        status: string
        validationErrors: unknown[]
        effective: { property?: { propertyType?: string } }
      }
    }

    expect(data.candidate.status).toBe('DRAFT')
    expect(data.candidate.validationErrors).toEqual([])
    expect(data.candidate.effective.property?.propertyType).toBe('OTHER')
  })

  it('keeps an invalid candidate invalid when correction is still invalid', async () => {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    const batchId = `batch-still-invalid-${randomUUID().slice(0, 8)}`
    await submitBatch(app, scraper, crawlRunId, {
      ...batchAllInvalidFixture,
      batchId
    })

    const invalidCandidate =
      await app.prisma.ingestionCandidate.findFirstOrThrow({
        where: {
          batch: { crawlRunId, batchId },
          status: 'INVALID'
        },
        include: { validationErrors: true }
      })

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/candidates/${invalidCandidate.id}`,
      headers: { ...opsAuth, 'content-type': 'application/json' },
      payload: {
        version: invalidCandidate.version,
        reasonCode: 'DATA_FIX',
        corrections: {
          property: { title: 'Still an invalid property type' }
        }
      }
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      candidate: {
        status: string
        corrected: { property?: { title?: string } }
        validationErrors: Array<{ path: string; code: string; message: string }>
      }
    }

    expect(data.candidate.status).toBe('INVALID')
    expect(data.candidate.corrected.property?.title).toBe(
      'Still an invalid property type'
    )
    expect(data.candidate.validationErrors.length).toBeGreaterThan(0)
    expect(
      data.candidate.validationErrors.some((error) =>
        error.path.includes('property.propertyType')
      )
    ).toBe(true)
  })

  it('rejects mass assignment and unknown body keys', async () => {
    const sourceRecordId = `BN-MASS-${randomUUID().slice(0, 8)}`
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, {
      ...batchSingleFixture,
      batchId: `batch-mass-assign-${randomUUID().slice(0, 8)}`,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${sourceRecordId}`,
          sourceRecordId
        }
      ]
    })

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' }
    })

    const topLevelUnknown = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/candidates/${candidate.id}`,
      headers: { ...opsAuth, 'content-type': 'application/json' },
      payload: {
        version: candidate.version,
        reasonCode: 'DATA_FIX',
        recordKey: 'hijacked',
        corrections: {
          property: { title: 'Nope' }
        }
      }
    })
    expectErrorEnvelope(topLevelUnknown, 400, 'INVALID_REQUEST_BODY')

    const correctionMassAssign = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/candidates/${candidate.id}`,
      headers: { ...opsAuth, 'content-type': 'application/json' },
      payload: {
        version: candidate.version,
        reasonCode: 'DATA_FIX',
        corrections: {
          identity: { strategy: 'FINGERPRINT' },
          property: { title: 'Nope' }
        }
      }
    })
    expectErrorEnvelope(correctionMassAssign, 400, 'INVALID_REQUEST_BODY')
  })

  it('returns version conflict for stale concurrent corrections', async () => {
    const sourceRecordId = `BN-CONCURRENT-${randomUUID().slice(0, 8)}`
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, {
      ...batchSingleFixture,
      batchId: `batch-concurrent-${randomUUID().slice(0, 8)}`,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${sourceRecordId}`,
          sourceRecordId
        }
      ]
    })

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' }
    })

    const payload = {
      version: candidate.version,
      reasonCode: 'DATA_FIX',
      corrections: {
        property: { title: 'Concurrent title' }
      }
    }

    const [first, second] = await Promise.all([
      app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/candidates/${candidate.id}`,
        headers: { ...opsAuth, 'content-type': 'application/json' },
        payload
      }),
      app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/candidates/${candidate.id}`,
        headers: { ...opsAuth, 'content-type': 'application/json' },
        payload
      })
    ])

    const statuses = [first.statusCode, second.statusCode].sort()
    expect(statuses).toEqual([200, 409])

    const failed =
      first.statusCode === 409
        ? expectErrorEnvelope(first, 409, 'VERSION_CONFLICT')
        : expectErrorEnvelope(second, 409, 'VERSION_CONFLICT')
    expect(failed).toBeTruthy()

    const stored = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: candidate.id }
    })
    expect(stored.version).toBe(candidate.version + 1)
  })

  it('rejects correction on terminal candidate states', async () => {
    const repeatId = `BN-APPROVED-${randomUUID().slice(0, 8)}`
    await seedApprovedListing(app.prisma, adminId, {
      sourceId: baanknetSourceId,
      sourceRecordId: repeatId,
      identityHash: 'a'.repeat(64),
      contentHash: 'b'.repeat(64)
    })

    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, {
      contractVersion: '1.0',
      batchId: `batch-approved-${randomUUID().slice(0, 8)}`,
      sequence: 1,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${repeatId}`,
          sourceRecordId: repeatId
        }
      ]
    })

    const approvedCandidate =
      await app.prisma.ingestionCandidate.findFirstOrThrow({
        where: { sourceRecordId: repeatId, status: 'APPROVED' }
      })

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/operations/candidates/${approvedCandidate.id}`,
      headers: { ...opsAuth, 'content-type': 'application/json' },
      payload: {
        version: approvedCandidate.version,
        reasonCode: 'DATA_FIX',
        corrections: {
          property: { title: 'Too late' }
        }
      }
    })
    expectErrorEnvelope(response, 409, 'CANDIDATE_STATE_CONFLICT')
  })
})
