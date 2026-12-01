import type { DbClient } from '../infra/db'

export async function findScraperCredentialByKeyId(
  db: DbClient,
  keyId: string
) {
  return db.scraperCredential.findUnique({
    where: { keyId },
    include: {
      scraper: {
        include: { source: true }
      }
    }
  })
}

export async function createScraperCredential(
  db: DbClient,
  data: {
    scraperId: string
    keyId: string
    secretHash: string
    createdById: string
  }
) {
  return db.scraperCredential.create({ data })
}

export async function touchScraperCredentialLastUsed(
  db: DbClient,
  id: string,
  lastUsedAt: Date
) {
  return db.scraperCredential.update({
    where: { id },
    data: { lastUsedAt }
  })
}
