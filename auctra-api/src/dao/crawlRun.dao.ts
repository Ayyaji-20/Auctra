import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

/** Fetch graph for listCrawlRuns / getCrawlRunDetail; HTTP mapping lives in crawlRunQuery.service.ts. */
export const crawlRunOperatorInclude = {
  source: { select: { code: true } },
  scraper: { select: { code: true } }
} as const

/** Fetch graph for crawler-owned run lookups that need source.code. */
export const crawlRunWithSourceCodeInclude = {
  source: { select: { code: true } }
} as const

export async function lockCrawlRunRow(db: DbClient, crawlRunId: string) {
  await db.crawlRun.update({
    where: { id: crawlRunId },
    data: { updatedAt: new Date() }
  })
}

export async function findCrawlRunByScraperAndClientRunId(
  db: DbClient,
  scraperId: string,
  clientRunId: string
) {
  return db.crawlRun.findUnique({
    where: { scraperId_clientRunId: { scraperId, clientRunId } }
  })
}

export async function findCrawlRunByIdAndScraper(
  db: DbClient,
  id: string,
  scraperId: string
) {
  return db.crawlRun.findFirst({
    where: { id, scraperId }
  })
}

export async function findCrawlRunByIdAndScraperWithSourceCode(
  db: DbClient,
  id: string,
  scraperId: string
) {
  return db.crawlRun.findFirst({
    where: { id, scraperId },
    include: crawlRunWithSourceCodeInclude
  })
}

export async function findCrawlRunSourceId(db: DbClient, id: string) {
  return db.crawlRun.findUniqueOrThrow({
    where: { id },
    select: { sourceId: true }
  })
}

export async function findCrawlRunByIdOrThrow(db: DbClient, id: string) {
  return db.crawlRun.findUniqueOrThrow({ where: { id } })
}

export async function createCrawlRun(
  db: DbClient,
  data: {
    scraperId: string
    sourceId: string
    clientRunId: string
    contractVersion: string
    scraperVersion: string
    runMode: Prisma.CrawlRunCreateInput['runMode']
    scope: Prisma.InputJsonValue
    startedAt: Date
  }
) {
  return db.crawlRun.create({ data })
}

export async function updateOpenCrawlRunByVersion(
  db: DbClient,
  input: {
    id: string
    scraperId: string
    version: number
    data: Prisma.CrawlRunUpdateManyMutationInput
  }
) {
  return db.crawlRun.updateMany({
    where: {
      id: input.id,
      scraperId: input.scraperId,
      version: input.version,
      status: { in: ['STARTED', 'RECEIVING'] }
    },
    data: input.data
  })
}

export async function findManyCrawlRuns(
  db: DbClient,
  where: Prisma.CrawlRunWhereInput,
  take: number
) {
  return db.crawlRun.findMany({
    where,
    include: crawlRunOperatorInclude,
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    take
  })
}

export async function findAccessibleCrawlRun(
  db: DbClient,
  where: Prisma.CrawlRunWhereInput
) {
  return db.crawlRun.findFirst({
    where,
    include: crawlRunOperatorInclude
  })
}
