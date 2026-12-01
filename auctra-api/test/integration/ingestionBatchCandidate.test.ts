import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { buildTestApp } from '../helpers/buildTestApp'
import {
  candidateFromRecord,
  createBatchData,
  createTestCrawlRun,
  sampleRecordFromFixture
} from '../helpers/ingestionPersistence'

type BatchWithCandidates = Prisma.IngestionBatchGetPayload<{
  include: { candidates: true }
}>

type BatchWithCandidatesAndErrors = Prisma.IngestionBatchGetPayload<{
  include: { candidates: { include: { validationErrors: true } } }
}>

describe('IngestionBatch / IngestionCandidate persistence', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>

  beforeAll(async () => {
    app = await buildTestApp()
  })

  afterAll(async () => {
    await app.close()
  })

  it('defines catalogue models in the Prisma schema', () => {
    const modelNames = Prisma.dmmf.datamodel.models.map((model) => model.name)
    expect(modelNames).toContain('Property')
    expect(modelNames).toContain('SourceListing')
    expect(modelNames).toContain('Auction')
  })

  it('persists CrawlRun -> Batch -> VALID candidate without catalogue rows', async () => {
    const run = await createTestCrawlRun(app.prisma)
    const record = sampleRecordFromFixture()
    const batchData = createBatchData(run.id)

    const batch = (await app.prisma.ingestionBatch.create({
      data: {
        ...batchData,
        candidates: {
          create: [candidateFromRecord(record, 'VALID')]
        }
      },
      include: { candidates: true }
    })) as BatchWithCandidates

    expect(batch.crawlRunId).toBe(run.id)
    expect(batch.candidates).toHaveLength(1)
    expect(batch.candidates[0]?.status).toBe('VALID')
    expect(batch.candidates[0]?.recordKey).toBe('BAANKNET:BN123')
    expect(batch.candidates[0]?.linkedPropertyId).toBeNull()
    expect(batch.candidates[0]?.linkedSourceListingId).toBeNull()
    expect(batch.validCount + batch.invalidCount).toBe(batch.recordCount)
  })

  it('persists INVALID candidate with validation errors', async () => {
    const run = await createTestCrawlRun(app.prisma)
    const record = sampleRecordFromFixture()
    const batchData = createBatchData(run.id, {
      validCount: 0,
      invalidCount: 1
    })

    const batch = (await app.prisma.ingestionBatch.create({
      data: {
        ...batchData,
        candidates: {
          create: [
            {
              ...candidateFromRecord(record, 'INVALID'),
              validationErrors: {
                create: [
                  {
                    fieldPath: 'property.address.line1',
                    code: 'MISSING_REQUIRED_FIELD',
                    message: 'Required field is missing'
                  },
                  {
                    fieldPath: 'auction.reservePrice.amount',
                    code: 'INVALID_MONEY_FORMAT',
                    message: 'Amount must be a decimal string'
                  }
                ]
              }
            }
          ]
        }
      },
      include: {
        candidates: { include: { validationErrors: true } }
      }
    })) as BatchWithCandidatesAndErrors

    expect(batch.candidates[0]?.status).toBe('INVALID')
    expect(batch.candidates[0]?.validationErrors).toHaveLength(2)
  })

  it('rejects duplicate batchId within the same crawl run', async () => {
    const run = await createTestCrawlRun(app.prisma)
    const batchId = `dup-batch-${randomUUID().slice(0, 8)}`

    await app.prisma.ingestionBatch.create({
      data: createBatchData(run.id, { batchId, sequence: 1 })
    })

    await expect(
      app.prisma.ingestionBatch.create({
        data: createBatchData(run.id, { batchId, sequence: 2 })
      })
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('rejects duplicate sequence within the same crawl run', async () => {
    const run = await createTestCrawlRun(app.prisma)

    await app.prisma.ingestionBatch.create({
      data: createBatchData(run.id, { batchId: 'batch-a', sequence: 1 })
    })

    await expect(
      app.prisma.ingestionBatch.create({
        data: createBatchData(run.id, { batchId: 'batch-b', sequence: 1 })
      })
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('rejects duplicate recordKey within the same batch', async () => {
    const run = await createTestCrawlRun(app.prisma)
    const record = sampleRecordFromFixture()

    const batch = await app.prisma.ingestionBatch.create({
      data: createBatchData(run.id)
    })

    await app.prisma.ingestionCandidate.create({
      data: {
        batchId: batch.id,
        ...candidateFromRecord(record, 'VALID')
      }
    })

    await expect(
      app.prisma.ingestionCandidate.create({
        data: {
          batchId: batch.id,
          ...candidateFromRecord(record, 'VALID')
        }
      })
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('rejects a batch without a crawl run parent', async () => {
    await expect(
      app.prisma.ingestionBatch.create({
        data: createBatchData(randomUUID())
      })
    ).rejects.toMatchObject({ code: 'P2003' })
  })

  it('rejects a candidate without a batch parent', async () => {
    const record = sampleRecordFromFixture()

    await expect(
      app.prisma.ingestionCandidate.create({
        data: {
          batchId: randomUUID(),
          ...candidateFromRecord(record, 'VALID')
        }
      })
    ).rejects.toMatchObject({ code: 'P2003' })
  })

  it('rejects non-positive batch sequence', async () => {
    const run = await createTestCrawlRun(app.prisma)

    await expect(
      app.prisma.ingestionBatch.create({
        data: createBatchData(run.id, { sequence: 0 })
      })
    ).rejects.toThrow()
  })

  it('rejects negative batch counts', async () => {
    const run = await createTestCrawlRun(app.prisma)

    await expect(
      app.prisma.ingestionBatch.create({
        data: createBatchData(run.id, {
          recordCount: 1,
          validCount: -1,
          invalidCount: 2
        })
      })
    ).rejects.toThrow()
  })

  it('rejects batch counts that do not reconcile', async () => {
    const run = await createTestCrawlRun(app.prisma)

    await expect(
      app.prisma.ingestionBatch.create({
        data: createBatchData(run.id, {
          recordCount: 2,
          validCount: 1,
          invalidCount: 0
        })
      })
    ).rejects.toThrow()
  })

  it('persists candidate lifecycle status values used before review', async () => {
    const run = await createTestCrawlRun(app.prisma)
    const record = sampleRecordFromFixture()
    const statuses = ['VALID', 'INVALID', 'DRAFT'] as const

    for (let index = 0; index < statuses.length; index++) {
      const status = statuses[index]!
      const batch = (await app.prisma.ingestionBatch.create({
        data: {
          ...createBatchData(run.id, {
            batchId: `status-${status.toLowerCase()}-${index}`,
            sequence: index + 1,
            validCount: status === 'INVALID' ? 0 : 1,
            invalidCount: status === 'INVALID' ? 1 : 0
          }),
          candidates: {
            create: [candidateFromRecord(record, status)]
          }
        },
        include: { candidates: true }
      })) as BatchWithCandidates

      expect(batch.candidates[0]?.status).toBe(status)
    }

    const pending = await app.prisma.ingestionCandidate.findMany({
      where: { status: 'DRAFT' },
      orderBy: { createdAt: 'desc' },
      take: 1
    })
    expect(pending[0]?.status).toBe('DRAFT')
  })

  it('cascades validation error deletion when candidate is removed in tests', async () => {
    const run = await createTestCrawlRun(app.prisma)
    const record = sampleRecordFromFixture()

    const batch = (await app.prisma.ingestionBatch.create({
      data: {
        ...createBatchData(run.id, {
          validCount: 0,
          invalidCount: 1
        }),
        candidates: {
          create: [
            {
              ...candidateFromRecord(record, 'INVALID'),
              validationErrors: {
                create: [
                  {
                    fieldPath: 'property.address.line1',
                    code: 'MISSING_REQUIRED_FIELD',
                    message: 'Required field is missing'
                  }
                ]
              }
            }
          ]
        }
      },
      include: {
        candidates: { include: { validationErrors: true } }
      }
    })) as BatchWithCandidatesAndErrors

    const candidateId = batch.candidates[0]!.id
    const errorId = batch.candidates[0]!.validationErrors[0]!.id

    await app.prisma.ingestionCandidate.delete({ where: { id: candidateId } })

    const orphaned = await app.prisma.candidateValidationError.findUnique({
      where: { id: errorId }
    })
    expect(orphaned).toBeNull()
  })
})
