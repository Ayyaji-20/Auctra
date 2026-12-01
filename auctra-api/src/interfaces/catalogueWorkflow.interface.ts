export const workflowBuckets = [
  'awaiting',
  'ready',
  'published',
  'unpublished',
  'archived',
  'rejected'
] as const
export type WorkflowBucket = (typeof workflowBuckets)[number]
export type WorkflowKind = 'PROPERTY' | 'AUCTION'
export type ApprovalDotStatus = 'APPROVED' | 'PENDING' | 'REJECTED'
export type WorkflowFilters = {
  q?: string
  city?: string
  bankName?: string
  propertyType?: string
  platform?: string
  status?: string
  auctionDateFrom?: string
  auctionDateTo?: string
  desk?: WorkflowBucket | 'all'
  sort?: string
}
export type CatalogueWorkflowRow = {
  id: string
  kind: WorkflowKind
  source: 'review' | 'catalogue'
  bucket: WorkflowBucket
  publicId: string | null
  reviewCaseId: string | null
  propertyId: string | null
  propertyPublicId: string | null
  reference: string
  propertyReference: string | null
  title: string
  city: string | null
  state: string | null
  propertyType: string | null
  bankName: string | null
  platform: string | null
  status: string | null
  startsAt: string | null
  reserveAmount: string | null
  currency: string | null
  updatedAt: string
  approvalCompleted: number
  approvalTotal: number
  /** One entry per approval step in approval order, for the list dots. */
  approvalSteps: ApprovalDotStatus[]
  linkedAuctionCount: number
  websiteState: 'PUBLISHED' | 'NOT_PUBLISHED' | 'REMOVED'
  updateReady: boolean
}
export type WorkflowCounts = Record<WorkflowBucket | 'all', number>

export type WebsiteVisibility = 'VISIBLE' | 'HIDDEN'
export type CatalogueWorkflowItem = CatalogueWorkflowRow & {
  websiteVisibility: WebsiteVisibility
}
