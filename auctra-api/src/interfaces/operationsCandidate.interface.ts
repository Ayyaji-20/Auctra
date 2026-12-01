import type {
  ChangeSummary,
  ObservationResolution
} from './catalogue.interface'
import type { ApprovalDocumentPreviewOut } from '../schemas/approvalDocuments'
import type {
  CandidateDocumentSummaryOut,
  ExistingCatalogueOut,
  FieldDiffEntryOut,
  PossiblePropertyMatchOut
} from './candidate.interface'
import type { SafeValidationErrorOut } from './ingestionQuery.interface'
import type { CandidateStatusValue } from '../schemas/shared'
import type { AssetClassValue } from '../modules/ingestion/contracts/v1/common'
import type {
  CandidateCorrectedData,
  SanitizedNormalizedOut
} from '../schemas/candidateData'

export type {
  CandidateDocumentSummaryOut,
  ExistingCatalogueOut,
  FieldDiffEntryOut,
  PossiblePropertyMatchOut
} from './candidate.interface'

export type OperationsCandidateLinkage = 'LINKED' | 'NO_MATCH'

export type OperationsCandidateChangeFlags = {
  identityChanged: boolean
  contentChanged: boolean
}

export type ListOperationsCandidatesFilters = {
  status?: CandidateStatusValue
  sourceId?: string
  crawlRunId?: string
  hasValidationErrors?: boolean
  observedAfter?: Date
  observedBefore?: Date
  resolution?: ObservationResolution
  assetClass?: AssetClassValue
}

export type OperationsCandidateSummaryOut = {
  candidateId: string
  recordKey: string
  sourceRecordId: string | null
  sourceUrl: string
  observedAt: string
  status: string
  sourceId: string
  sourceCode: string
  crawlRunId: string
  batchId: string
  batchSequence: number
  linkage: OperationsCandidateLinkage
  resolution: ObservationResolution | null
  changeFlags: OperationsCandidateChangeFlags | null
  assetClass: AssetClassValue
  errorCount: number
  errors: SafeValidationErrorOut[]
}

export type OperationsCandidateListOut = {
  items: OperationsCandidateSummaryOut[]
  total: number
}

export type OperationsCandidateDetailOut = {
  candidate: {
    id: string
    status: string
    version: number
    recordKey: string
    sourceRecordId: string | null
    sourceUrl: string
    observedAt: string
    assetClass: AssetClassValue
    normalized: Partial<SanitizedNormalizedOut>
    corrected: CandidateCorrectedData | null
    effective: Partial<SanitizedNormalizedOut>
    identityHash: string | null
    contentHash: string | null
    validationErrors: SafeValidationErrorOut[]
    documentSummary: CandidateDocumentSummaryOut
    documents: ApprovalDocumentPreviewOut[]
  }
  sourceContext: {
    sourceId: string
    sourceCode: string
    sourcePropertyId: string | null
    crawlRunId: string
    clientRunId: string
    batchId: string
    sequence: number
    scraperId: string
    scraperCode: string
  }
  linkage: {
    linkedPropertyId: string | null
    linkedSourceListingId: string | null
    reviewCaseId: string | null
    linkage: OperationsCandidateLinkage
  }
  observation: {
    resolution: ObservationResolution | null
    changeSummary: ChangeSummary | null
    latestAuditAction: string | null
  }
  existingCatalogue: ExistingCatalogueOut
  fieldDiff: {
    assetClass: FieldDiffEntryOut[]
    property: FieldDiffEntryOut[]
    auction: FieldDiffEntryOut[]
  }
  possibleMatches: PossiblePropertyMatchOut[]
}
