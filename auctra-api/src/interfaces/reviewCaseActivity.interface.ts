export type ReviewActivityKind = 'PROPERTY' | 'AUCTION'

export type ReviewActivityItemOut = {
  id: string
  action: string
  scope: ReviewActivityKind | 'CASE'
  cycle: number | null
  createdAt: string
  actorName: string | null
  groupName: string | null
  reasonNote: string | null
  changes: Array<{ path: string; before: unknown; after: unknown }>
  documents: { added: number; removed: number } | null
}

export type ReviewActivityPageOut = {
  items: ReviewActivityItemOut[]
  total: number
  nextCursor: string | null
}
