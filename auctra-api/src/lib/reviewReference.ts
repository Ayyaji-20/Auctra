/**
 * Formats a ReviewCase reference number into the canonical Auctra human-readable string.
 *
 * The number is padded to 6 digits. When the counter exceeds 999,999 the number
 * is still correct and readable — padding simply drops naturally (e.g. REV-1000000).
 *
 * Examples:
 *   1       → "REV-000001"
 *   123     → "REV-000123"
 *   1000000 → "REV-1000000"
 *
 * IMPORTANT: This function accepts a BigInt (as returned by Prisma) and converts
 * it to a plain string, making it safe to include in JSON responses.
 */
export function formatReviewReference(
  referenceNumber: bigint | number
): string {
  return `REV-${referenceNumber.toString().padStart(6, '0')}`
}

/**
 * Formats a Property reference number into the canonical Auctra human-readable string (e.g. PROP-000456).
 */
export function formatPropertyReference(
  referenceNumber: bigint | number
): string {
  return `PROP-${referenceNumber.toString().padStart(6, '0')}`
}

/**
 * Formats an Auction reference number into the canonical Auctra human-readable string (e.g. AUC-000789).
 */
export function formatAuctionReference(
  referenceNumber: bigint | number
): string {
  return `AUC-${referenceNumber.toString().padStart(6, '0')}`
}
