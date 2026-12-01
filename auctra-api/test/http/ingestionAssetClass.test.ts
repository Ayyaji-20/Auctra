import { readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp } from '../helpers/buildTestApp'
import { expectSuccessEnvelope } from '../helpers/envelope'
import { getBaanknetSourceId } from '../helpers/cataloguePersistence'
import { loginAsCreatedGroupMember, loginAsGroup } from '../helpers/rbac'
import { approveThroughSeededWorkflow } from '../helpers/approvalFlow'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'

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

const vehicleRecordFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/record.valid-asset-class-vehicle.json'
    ),
    'utf8'
  )
)

/**
 * Both fixtures share one address; cross-source matching groups records by address,
 * so each test record gets its own address line to stay a separate review case.
 */
function withOwnAddress<
  T extends { sourceRecordId: string; property: { address: object } }
>(record: T): T {
  return {
    ...record,
    property: {
      ...record.property,
      address: {
        ...record.property.address,
        line1: `source address ${record.sourceRecordId}`
      }
    }
  }
}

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
  records: unknown[]
) {
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
    headers: {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': randomUUID()
    },
    payload: {
      ...batchSingleFixture,
      batchId: `batch-asset-${randomUUID().slice(0, 8)}`,
      records
    }
  })
  expectSuccessEnvelope(response, 201)
}

describe('ingestion assetClass', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let scraper!: RegisteredScraper
  let opsAuth!: Record<string, string>
  let legalAuth!: Record<string, string>
  let bankAuth!: Record<string, string>
  let financeAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    const baanknetSourceId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetSourceId)
    opsAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    legalAuth = (await loginAsCreatedGroupMember(app, 'LEGAL')).headers
    bankAuth = (await loginAsCreatedGroupMember(app, 'BANK')).headers
    financeAuth = (await loginAsCreatedGroupMember(app, 'FINANCE')).headers
  })

  afterAll(async () => {
    await app.close()
  })

  it('ingests VEHICLE without overwriting subType, filters ops, and materializes on approve', async () => {
    const vehicleId = `BN-VEH-${randomUUID().slice(0, 8)}`
    const landId = `BN-LAND-${randomUUID().slice(0, 8)}`
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, [
      withOwnAddress({
        ...vehicleRecordFixture,
        recordKey: `BAANKNET:${vehicleId}`,
        sourceRecordId: vehicleId
      }),
      withOwnAddress({
        ...batchSingleFixture.records[0],
        recordKey: `BAANKNET:${landId}`,
        sourceRecordId: landId
      })
    ])

    const vehicle = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId: vehicleId, status: 'DRAFT' }
    })
    const land = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId: landId, status: 'DRAFT' }
    })
    expect(vehicle.assetClass).toBe('VEHICLE')
    expect(land.assetClass).toBe('PROPERTY')
    expect(
      (vehicle.normalizedData as { property?: { subType?: string } }).property
        ?.subType
    ).toBe('Others')

    const filtered = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/candidates?crawlRunId=${crawlRunId}&assetClass=VEHICLE`,
        headers: opsAuth
      }),
      200
    ).data as {
      items: Array<{ candidateId: string; assetClass: string }>
      total: number
    }
    expect(filtered.total).toBe(1)
    expect(filtered.items).toEqual([
      expect.objectContaining({
        candidateId: vehicle.id,
        assetClass: 'VEHICLE'
      })
    ])

    const detail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/candidates/${vehicle.id}`,
        headers: opsAuth
      }),
      200
    ).data as {
      candidate: {
        assetClass: string
        version: number
        effective: { assetClass?: string; property?: { subType?: string } }
      }
    }
    expect(detail.candidate.assetClass).toBe('VEHICLE')
    expect(detail.candidate.effective.assetClass).toBe('VEHICLE')
    expect(detail.candidate.effective.property?.subType).toBe('Others')

    const reviewCase = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: vehicle.id },
      include: { reviewCase: true }
    })
    expect(reviewCase.reviewCase).not.toBeNull()

    await approveThroughSeededWorkflow(app, {
      reviewCaseId: reviewCase.reviewCase!.id,
      version: reviewCase.reviewCase!.version,
      opsAuth,
      legalAuth,
      bankAuth,
      financeAuth
    })

    const approved = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: vehicle.id }
    })
    const property = await app.prisma.property.findUniqueOrThrow({
      where: { id: approved.linkedPropertyId! }
    })
    expect(property.assetClass).toBe('VEHICLE')
    expect(property.subType).toBe('Others')
  })

  it('corrects assetClass onto the candidate column', async () => {
    const sourceRecordId = `BN-AC-FIX-${randomUUID().slice(0, 8)}`
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, [
      {
        ...batchSingleFixture.records[0],
        recordKey: `BAANKNET:${sourceRecordId}`,
        sourceRecordId
      }
    ])
    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' }
    })
    expect(candidate.assetClass).toBe('PROPERTY')

    const patched = expectSuccessEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/candidates/${candidate.id}`,
        headers: { ...opsAuth, 'content-type': 'application/json' },
        payload: {
          version: candidate.version,
          reasonCode: 'DATA_FIX',
          corrections: { assetClass: 'MACHINERY' }
        }
      }),
      200
    ).data as {
      candidate: { assetClass: string; effective: { assetClass?: string } }
    }
    expect(patched.candidate.assetClass).toBe('MACHINERY')
    expect(patched.candidate.effective.assetClass).toBe('MACHINERY')

    const updated = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: candidate.id }
    })
    expect(updated.assetClass).toBe('MACHINERY')
  })
})
