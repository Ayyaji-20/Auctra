import type { PrismaClient } from '@prisma/client'
import { isPlainObject } from '../../../shared/objects'

const BATCH = 500

/**
 * Hiding a document used to flag every upload with the same checksum, on every listing.
 * Keeps the flag only where that listing's own latest hide/restore action was a hide.
 */
export async function repairHiddenDocumentFlags(
  prisma: PrismaClient,
  options: { dryRun?: boolean } = {}
) {
  const hiddenOnRecord = new Map<string, boolean>()
  let cursor: string | undefined
  for (;;) {
    const events = await prisma.auditEvent.findMany({
      where: {
        targetType: 'ingestion_candidate',
        action: {
          in: ['CANDIDATE_DOCUMENT_HIDDEN', 'CANDIDATE_DOCUMENT_RESTORED']
        }
      },
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, targetId: true, action: true, afterData: true }
    })
    if (events.length === 0) break
    const candidates = await prisma.ingestionCandidate.findMany({
      where: { id: { in: events.map((event) => event.targetId) } },
      select: { id: true, recordKey: true }
    })
    for (const event of events) {
      const recordKey = candidates.find(
        (item) => item.id === event.targetId
      )?.recordKey
      const checksum = isPlainObject(event.afterData)
        ? event.afterData.checksumSha256
        : null
      if (!recordKey || typeof checksum !== 'string') continue
      hiddenOnRecord.set(
        `${recordKey}\n${checksum}`,
        event.action === 'CANDIDATE_DOCUMENT_HIDDEN'
      )
    }
    cursor = events[events.length - 1]!.id
    if (events.length < BATCH) break
  }

  let restored = 0
  let uploadCursor: string | undefined
  for (;;) {
    const rows = await prisma.ingestionAssetUpload.findMany({
      where: { isDeleted: true },
      take: BATCH,
      ...(uploadCursor ? { cursor: { id: uploadCursor }, skip: 1 } : {}),
      orderBy: { id: 'asc' },
      select: { id: true, recordKey: true, checksumSha256: true }
    })
    if (rows.length === 0) break
    const wrongly = rows
      .filter(
        (row) =>
          hiddenOnRecord.get(`${row.recordKey}\n${row.checksumSha256}`) !== true
      )
      .map((row) => row.id)
    if (wrongly.length && !options.dryRun)
      await prisma.ingestionAssetUpload.updateMany({
        where: { id: { in: wrongly }, isDeleted: true },
        data: { isDeleted: false }
      })
    restored += wrongly.length
    uploadCursor = rows[rows.length - 1]!.id
    if (rows.length < BATCH) break
  }
  return { restored }
}
