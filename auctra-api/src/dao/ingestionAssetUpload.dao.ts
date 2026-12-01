import type { IngestionAssetKind, Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

export async function findCompletedAssetByRecordChecksum(
  db: DbClient,
  input: {
    sourceId: string
    recordKey: string
    assetKind: IngestionAssetKind
    originalFilename: string
    checksumSha256: string
  }
) {
  return db.ingestionAssetUpload.findFirst({
    where: {
      recordKey: input.recordKey,
      assetKind: input.assetKind,
      originalFilename: input.originalFilename,
      checksumSha256: input.checksumSha256,
      status: 'COMPLETED',
      isDeleted: false,
      scraper: { sourceId: input.sourceId }
    },
    include: { scraper: { select: { sourceId: true } } }
  })
}

export async function findAssetUploadByStorage(
  db: DbClient,
  storageBucket: string,
  storageKey: string
) {
  return db.ingestionAssetUpload.findUnique({
    where: { storageBucket_storageKey: { storageBucket, storageKey } },
    include: { scraper: { select: { sourceId: true } } }
  })
}

export async function findAssetUploadById(db: DbClient, id: string) {
  return db.ingestionAssetUpload.findUnique({ where: { id } })
}

export async function findAssetUploadByIdAndScraper(
  db: DbClient,
  id: string,
  scraperId: string
) {
  return db.ingestionAssetUpload.findFirst({
    where: { id, scraperId }
  })
}

export async function findAssetUploadByScraperStorage(
  db: DbClient,
  scraperId: string,
  storageBucket: string,
  storageKey: string
) {
  return db.ingestionAssetUpload.findFirst({
    where: { scraperId, storageBucket, storageKey }
  })
}

export async function updateIngestionAssetUploadById(
  db: DbClient,
  id: string,
  data: Prisma.IngestionAssetUploadUpdateInput
) {
  return db.ingestionAssetUpload.update({
    where: { id },
    data
  })
}

export async function upsertIngestionAssetUploadByStorage(
  db: DbClient,
  input: {
    storageBucket: string
    storageKey: string
    create: Prisma.IngestionAssetUploadUncheckedCreateInput
    update: Prisma.IngestionAssetUploadUncheckedUpdateInput
  }
) {
  return db.ingestionAssetUpload.upsert({
    where: {
      storageBucket_storageKey: {
        storageBucket: input.storageBucket,
        storageKey: input.storageKey
      }
    },
    create: input.create,
    update: input.update
  })
}

type StorageKeyRef = { storageBucket: string; storageKey: string }

function uniqueStorageKeyRefs(keys: StorageKeyRef[]): StorageKeyRef[] {
  const unique = new Map<string, StorageKeyRef>()
  for (const key of keys) {
    unique.set(`${key.storageBucket}\u0000${key.storageKey}`, key)
  }
  return [...unique.values()]
}

function storageKeyGroups(keys: StorageKeyRef[]) {
  const groups = new Map<string, string[]>()
  for (const key of uniqueStorageKeyRefs(keys)) {
    const storageKeys = groups.get(key.storageBucket)
    if (storageKeys) {
      storageKeys.push(key.storageKey)
      continue
    }
    groups.set(key.storageBucket, [key.storageKey])
  }
  return [...groups.entries()].map(([storageBucket, storageKeys]) => ({
    storageBucket,
    storageKeys
  }))
}

export async function findCompletedAssetUploadsForKeys(
  db: DbClient,
  input: {
    sourceId: string
    keys: StorageKeyRef[]
  }
) {
  if (input.keys.length === 0) {
    return []
  }

  return db.ingestionAssetUpload.findMany({
    where: {
      scraper: { sourceId: input.sourceId },
      status: 'COMPLETED',
      isDeleted: false,
      OR: storageKeyGroups(input.keys).map((group) => ({
        storageBucket: group.storageBucket,
        storageKey: { in: group.storageKeys }
      }))
    },
    select: {
      storageBucket: true,
      storageKey: true,
      etag: true,
      checksumSha256: true,
      byteSize: true,
      mimeType: true
    }
  })
}

/** Checksums hidden on this listing's record; a later crawl of it stays hidden. */
export async function findDeletedChecksums(
  db: DbClient,
  recordKey: string,
  checksums: string[]
): Promise<Set<string>> {
  if (checksums.length === 0) {
    return new Set()
  }
  const rows = await db.ingestionAssetUpload.findMany({
    where: {
      recordKey,
      checksumSha256: { in: checksums },
      isDeleted: true
    },
    select: { checksumSha256: true },
    distinct: ['checksumSha256']
  })
  return new Set(rows.map((row) => row.checksumSha256))
}

export async function updateAssetUploadsDeletedByRecordChecksum(
  db: DbClient,
  input: { recordKey: string; checksumSha256: string },
  isDeleted: boolean
) {
  return db.ingestionAssetUpload.updateMany({
    where: { recordKey: input.recordKey, checksumSha256: input.checksumSha256 },
    data: { isDeleted }
  })
}
