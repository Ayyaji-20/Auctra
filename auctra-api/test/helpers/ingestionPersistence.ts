import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import type { Prisma } from '@prisma/client'
import {
  buildNormalizedDataFromRecord,
  ingestionRecordSchema
} from '../../src/modules/ingestion/contracts/v1'
import { SUPER_ADMIN_EMAIL } from '../../src/modules/access/superAdmin'
import { getBaanknetSourceId } from './cataloguePersistence'

const batchFixture = JSON.parse(
  readFileSync(
    join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/batch.valid-single-record.json'
    ),
    'utf8'
  )
) as {
  contractVersion: string
  batchId: string
  sequence: number
  records: Record<string, unknown>[]
}

export function requestHash(body: unknown): string {
  return createHash('sha256').update(JSON.stringify(body)).digest('hex')
}

export async function createTestCrawlRun(
  prisma: PrismaClient,
  overrides: Partial<Prisma.CrawlRunCreateInput> = {}
) {
  const sourceId = await getBaanknetSourceId(prisma)
  let scraper = await prisma.scraper.findFirst({
    where: { sourceId }
  })
  if (!scraper) {
    const actor = await prisma.user.findFirstOrThrow({
      where: { email: SUPER_ADMIN_EMAIL },
      select: { id: true }
    })
    scraper = await prisma.scraper.create({
      data: {
        sourceId,
        code: 'TEST-HELPER',
        name: 'Test helper scraper',
        createdById: actor.id,
        updatedById: actor.id
      }
    })
  }

  return prisma.crawlRun.create({
    data: {
      scraper: { connect: { id: scraper.id } },
      source: { connect: { id: sourceId } },
      clientRunId: randomUUID(),
      contractVersion: '1.0',
      runMode: 'TARGETED',
      scope: { city: 'Bengaluru', bank: 'Union Bank', pageLimit: 10 },
      startedAt: new Date('2026-08-15T08:30:00Z'),
      ...overrides
    }
  })
}

export function sampleRecordFromFixture() {
  return batchFixture.records[0] as {
    recordKey: string
    sourceRecordId: string
    sourceUrl: string
    observedAt: string
    hashes: {
      listingHash: string
      auctionHash: string
      hashVersion: string
    }
    property: Record<string, unknown>
    auction: Record<string, unknown>
  }
}

export function batchResponseBody(input: {
  crawlRunId: string
  batchId?: string
  sequence?: number
}) {
  return {
    crawlRunId: input.crawlRunId,
    batchId: input.batchId ?? `batch-${randomUUID().slice(0, 8)}`,
    sequence: input.sequence ?? 1,
    status: 'ACCEPTED',
    recordCount: 1,
    validCount: 1,
    invalidCount: 0,
    results: [
      {
        recordKey: 'BAANKNET:BN123',
        status: 'VALID',
        errors: []
      }
    ]
  }
}

export function createBatchData(
  crawlRunId: string,
  overrides: {
    batchId?: string
    sequence?: number
    recordCount?: number
    validCount?: number
    invalidCount?: number
    requestHash?: string
    responseBody?: Prisma.InputJsonValue
  } = {}
) {
  const batchId = overrides.batchId ?? `batch-${randomUUID().slice(0, 8)}`
  const sequence = overrides.sequence ?? 1
  const recordCount = overrides.recordCount ?? 1
  const validCount = overrides.validCount ?? 1
  const invalidCount = overrides.invalidCount ?? 0
  const responseBody =
    overrides.responseBody ??
    batchResponseBody({ crawlRunId, batchId, sequence })

  return {
    crawlRunId,
    batchId,
    sequence,
    contractVersion: '1.0',
    requestHash:
      overrides.requestHash ??
      requestHash({ contractVersion: '1.0', batchId, sequence }),
    recordCount,
    validCount,
    invalidCount,
    responseBody
  }
}

export function candidateFromRecord(
  record: ReturnType<typeof sampleRecordFromFixture>,
  status: 'VALID' | 'INVALID' | 'DRAFT' = 'VALID'
): Prisma.IngestionCandidateUncheckedCreateWithoutBatchInput {
  const parsed = ingestionRecordSchema.safeParse(record)
  const normalizedData = parsed.success
    ? buildNormalizedDataFromRecord(parsed.data)
    : ({} as Prisma.InputJsonValue)

  return {
    recordKey: record.recordKey,
    sourceRecordId: record.sourceRecordId,
    sourceUrl: record.sourceUrl,
    observedAt: new Date(record.observedAt),
    status,
    rawData: record as Prisma.InputJsonValue,
    normalizedData: normalizedData as Prisma.InputJsonValue,
    identityHash: record.hashes.listingHash,
    contentHash: record.hashes.auctionHash
  }
}
