import { createHash } from 'node:crypto'

export type PropertyFingerprintInput = {
  publicSnapshotVersion?: number | null
  reservePrice?: string | number | null
  auctionStartsAt?: Date | string | null
  status?: string | null
}

/**
 * Generates a deterministic SHA-256 fingerprint for property attributes.
 * If customer-meaningful details change (price drop, new auction date, etc.),
 * this fingerprint changes, allowing repeat property detection to re-send.
 */
export function generatePropertyFingerprint(
  input: PropertyFingerprintInput
): string {
  const version = input.publicSnapshotVersion ?? 1
  const price = input.reservePrice != null ? String(input.reservePrice) : ''
  const dateStr =
    input.auctionStartsAt instanceof Date
      ? input.auctionStartsAt.toISOString()
      : input.auctionStartsAt != null
        ? String(input.auctionStartsAt)
        : ''
  const status = input.status ?? ''

  const raw = `${version}:${price}:${dateStr}:${status}`
  return createHash('sha256').update(raw).digest('hex')
}
