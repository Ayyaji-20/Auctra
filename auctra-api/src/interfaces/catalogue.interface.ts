import type { ObservationResolutionValue } from '../schemas/shared'

export type ChangeSummary = {
  identityChanged: boolean
  contentChanged: boolean
  previousIdentityHash: string | null
  previousContentHash: string | null
  observedAt: string
}

export type ObservationLinkage = 'LINKED' | 'NO_MATCH'

export type ObservationResolution = ObservationResolutionValue

export type ObservationOutcome = {
  linkage: ObservationLinkage
  resolution: ObservationResolution
  linkedSourceListingId: string | null
  linkedPropertyId: string | null
  changeSummary: ChangeSummary | null
  reactivated: boolean
  recordKey: string
  sourceRecordId: string | null
}
