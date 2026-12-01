export function normalizeIngestionAssetEtag(
  value: string | null | undefined
): string | null {
  if (value == null) {
    return null
  }

  let normalized = value.trim()
  if (normalized.toUpperCase().startsWith('W/')) {
    normalized = normalized.slice(2).trim()
  }

  if (
    normalized.length >= 2 &&
    normalized.startsWith('"') &&
    normalized.endsWith('"')
  ) {
    normalized = normalized.slice(1, -1)
  }

  return normalized.length > 0 ? normalized : null
}
