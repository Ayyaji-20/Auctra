/** The photo shown on a property card: the approved public primary photo, else the first by id. */
export function selectPrimaryPublicPhoto<
  T extends {
    isPublic: boolean
    reviewStatus: string
    documentType: string
    isPrimary: boolean | null
    publicId: string
  }
>(documents: T[]): T | undefined {
  const photos = documents.filter(
    (document) =>
      document.isPublic &&
      document.reviewStatus === 'APPROVED' &&
      document.documentType.toUpperCase() === 'PHOTO'
  )
  const primary = photos.find((photo) => photo.isPrimary === true)
  if (primary) {
    return primary
  }
  return [...photos].sort((left, right) =>
    left.publicId.localeCompare(right.publicId)
  )[0]
}
