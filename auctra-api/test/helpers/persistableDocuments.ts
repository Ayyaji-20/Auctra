import { createHash, randomUUID } from 'node:crypto'

export function hexChecksum(seed: string): string {
  return createHash('sha256').update(seed).digest('hex')
}

export function persistablePhoto(seed: string = randomUUID()) {
  const checksumSha256 = hexChecksum(`photo:${seed}`)
  return {
    documentType: 'PHOTO',
    originalFilename: 'front.jpg',
    mimeType: 'image/jpeg',
    checksumSha256,
    storageBucket: 'auctra-storage-test',
    storageKey: `ingestion/test/${seed}/front.jpg`,
    byteSize: 245,
    isPrimary: true
  }
}

export function persistableNotice(seed: string = randomUUID()) {
  const checksumSha256 = hexChecksum(`notice:${seed}`)
  return {
    documentType: 'NOTICE',
    originalFilename: 'notice.pdf',
    mimeType: 'application/pdf',
    checksumSha256,
    storageBucket: 'auctra-storage-test',
    storageKey: `ingestion/test/${seed}/notice.pdf`,
    byteSize: 1024
  }
}
