import type { FastifyInstance } from 'fastify'
import { findCrawlRunByIdAndScraperWithSourceCode } from '../../dao/crawlRun.dao'
import { findCompletedAssetUploadsForKeys } from '../../dao/ingestionAssetUpload.dao'
import { env } from '../../config/env'
import {
  BadRequestError,
  ConflictError,
  NotFoundError
} from '../../http/errors'
import type { ScraperPrincipal } from '../../lib/principal'
import type {
  IngestionAssetLookupOut,
  LookupIngestionAssetsBody
} from '../../schemas/ingestionAsset'
import { isOpenRun } from './crawlRunLifecycle'
import { normalizeIngestionAssetEtag } from './ingestionAssetEtag'
import {
  buildIngestionAssetStorageKey,
  legacyIngestionAssetStorageKey
} from './ingestionAssetKey.service'

type LookupFile = LookupIngestionAssetsBody['files'][number]

function lookupFileIdentity(file: LookupFile): string {
  const etag = normalizeIngestionAssetEtag(file.etag) ?? ''
  return `${file.assetKind}\u0000${file.originalFilename}\u0000${etag}`
}

function assertUniqueLookupFiles(files: LookupFile[]): void {
  const seen = new Set<string>()
  for (const file of files) {
    const identity = lookupFileIdentity(file)
    if (seen.has(identity)) {
      throw new BadRequestError(
        'Lookup files must not repeat originalFilename, assetKind, and etag',
        'DUPLICATE_LOOKUP_FILE'
      )
    }
    seen.add(identity)
  }
}

export function canReuseLookupAsset(
  requestEtag: string | null,
  storedEtag: string | null | undefined
): boolean {
  const stored = normalizeIngestionAssetEtag(storedEtag)
  return requestEtag != null && stored != null && requestEtag === stored
}

function needDownloadResult(
  file: LookupFile
): IngestionAssetLookupOut['files'][number] {
  return {
    originalFilename: file.originalFilename,
    assetKind: file.assetKind,
    etag: normalizeIngestionAssetEtag(file.etag),
    decision: 'NEED_DOWNLOAD',
    storageBucket: null,
    storageKey: null,
    checksumSha256: null,
    byteSize: null,
    mimeType: null
  }
}

function reuseResult(
  file: LookupFile,
  stored: {
    storageBucket: string
    storageKey: string
    checksumSha256: string
    byteSize: bigint
    mimeType: string
  }
): IngestionAssetLookupOut['files'][number] {
  return {
    originalFilename: file.originalFilename,
    assetKind: file.assetKind,
    etag: normalizeIngestionAssetEtag(file.etag),
    decision: 'REUSE',
    storageBucket: stored.storageBucket,
    storageKey: stored.storageKey,
    checksumSha256: stored.checksumSha256,
    byteSize: Number(stored.byteSize),
    mimeType: stored.mimeType
  }
}

export async function lookupIngestionAssets(
  fastify: FastifyInstance,
  principal: ScraperPrincipal,
  body: LookupIngestionAssetsBody
): Promise<{ data: IngestionAssetLookupOut; statusCode: number }> {
  assertUniqueLookupFiles(body.files)

  const run = await findCrawlRunByIdAndScraperWithSourceCode(
    fastify.prisma,
    body.crawlRunId,
    principal.scraperId
  )
  if (!run) {
    throw new NotFoundError('Crawl run not found', 'RUN_NOT_FOUND')
  }
  if (!isOpenRun(run)) {
    throw new ConflictError('Crawl run is closed', 'RUN_CLOSED')
  }

  const storageBucket = env.S3_BUCKET
  const filesWithKeys = body.files.map((file) => {
    const keyInput = {
      sourceCode: run.source.code,
      recordKey: body.recordKey,
      assetKind: file.assetKind,
      originalFilename: file.originalFilename,
      mimeType: file.mimeType,
      etag: file.etag
    }
    return {
      file,
      etag: normalizeIngestionAssetEtag(file.etag),
      storageKey: buildIngestionAssetStorageKey(keyInput),
      legacyStorageKey: legacyIngestionAssetStorageKey(keyInput)
    }
  })

  const completedUploads = await findCompletedAssetUploadsForKeys(
    fastify.prisma,
    {
      sourceId: principal.sourceId,
      keys: filesWithKeys.flatMap((item) =>
        [item.storageKey, item.legacyStorageKey]
          .filter((storageKey): storageKey is string => storageKey !== null)
          .map((storageKey) => ({ storageBucket, storageKey }))
      )
    }
  )

  const completedByKey = new Map(
    completedUploads.map((upload) => [upload.storageKey, upload])
  )

  const files = filesWithKeys.map(
    ({ file, etag, storageKey, legacyStorageKey }) => {
      const stored =
        completedByKey.get(storageKey) ??
        (legacyStorageKey ? completedByKey.get(legacyStorageKey) : undefined)
      if (!stored || !canReuseLookupAsset(etag, stored.etag)) {
        return needDownloadResult(file)
      }
      return reuseResult(file, stored)
    }
  )

  return {
    data: {
      recordKey: body.recordKey,
      files
    },
    statusCode: 200
  }
}
