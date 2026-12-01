import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

const scraperCredentialsInclude = {
  credentials: { orderBy: { issuedAt: 'desc' as const } }
} as const

export async function findManyScrapersWithCredentials(db: DbClient) {
  return db.scraper.findMany({
    include: scraperCredentialsInclude,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
  })
}

export async function findScraperByIdWithCredentials(db: DbClient, id: string) {
  return db.scraper.findUnique({
    where: { id },
    include: scraperCredentialsInclude
  })
}

export async function findScraperById(db: DbClient, id: string) {
  return db.scraper.findUnique({ where: { id } })
}

export async function findScraperSourceBinding(db: DbClient, id: string) {
  return db.scraper.findUnique({
    where: { id },
    select: { sourceId: true, status: true }
  })
}

export async function findScraperScheduleInterval(db: DbClient, id: string) {
  return db.scraper.findUniqueOrThrow({
    where: { id },
    select: { scheduleIntervalSeconds: true }
  })
}

export async function createScraper(
  db: DbClient,
  data: {
    sourceId: string
    code: string
    name: string
    description: string | null
    contractVersion: string
    createdById: string
    updatedById: string
  }
) {
  return db.scraper.create({ data })
}

export async function updateScraperStatusByIdVersionFrom(
  db: DbClient,
  id: string,
  version: number,
  from: 'ACTIVE' | 'DISABLED',
  to: 'ACTIVE' | 'DISABLED',
  updatedById: string
) {
  return db.scraper.updateMany({
    where: { id, version, status: from },
    data: {
      status: to,
      version: { increment: 1 },
      updatedById
    }
  })
}

export async function updateScraperByIdAndVersion(
  db: DbClient,
  id: string,
  version: number,
  data: Prisma.ScraperUpdateManyMutationInput
) {
  return db.scraper.updateMany({
    where: { id, version },
    data
  })
}

export async function updateScraperNextRunAt(
  db: DbClient,
  id: string,
  nextRunAt: Date
) {
  return db.scraper.update({
    where: { id },
    data: { nextRunAt }
  })
}
