import type { ApprovalDocumentPreviewOut } from '../../../../schemas/approvalDocuments'

export function groupApprovalWorkspaceDocuments<
  T extends Pick<
    ApprovalDocumentPreviewOut,
    'checksumSha256' | 'sourceReferences'
  > &
    Partial<Pick<ApprovalDocumentPreviewOut, 'sourceOrigin'>>
>(
  documents: T[],
  sourceAuctionId?: string | null,
  options: { includeSharedInAuction?: boolean } = {}
) {
  const unique = new Map<string, T>()
  for (const document of documents) {
    const previous = unique.get(document.checksumSha256)
    unique.set(
      document.checksumSha256,
      previous
        ? {
            ...previous,
            sourceReferences: [
              ...(previous.sourceReferences ?? []),
              ...(document.sourceReferences ?? [])
            ]
          }
        : document
    )
  }
  const property: T[] = []
  const auction: T[] = []
  const unassigned: T[] = []
  for (const document of unique.values()) {
    const references = document.sourceReferences ?? []
    // Before scoped ingestion, scraped documents came from the property page.
    const legacyProperty =
      references.length === 0 && document.sourceOrigin !== 'ADMIN'
    const isProperty =
      legacyProperty ||
      references.some((reference) => reference.subjectScope === 'PROPERTY')
    if (isProperty) {
      property.push(document)
    }
    if (
      (!isProperty || options.includeSharedInAuction) &&
      references.some(
        (reference) =>
          reference.subjectScope === 'AUCTION' &&
          reference.sourceAuctionId === sourceAuctionId
      )
    ) {
      auction.push(document)
    } else if (!isProperty && references.length === 0) {
      unassigned.push(document)
    }
  }
  return { property, auction, unassigned }
}
