import type { ObservationResolution } from '../../interfaces/catalogue.interface'
import type { ReviewCaseDecisionBody } from '../../schemas/reviewCase'
import { observationAuditAfterDataSchema } from '../../schemas/auditAfterData'
import type { DbClient } from '../../infra/db'
import { findLatestAuditEvent } from '../../dao/auditEvent.dao'

const OBSERVATION_ACTIONS = [
  'CANDIDATE_OBSERVED',
  'CANDIDATE_AUTO_ACKNOWLEDGED',
  'SOURCE_LISTING_OBSERVATION_CHANGED',
  'SOURCE_LISTING_REACTIVATED'
] as const

export async function getLatestObservationAuditForCandidate(
  db: DbClient,
  candidateId: string
) {
  return findLatestAuditEvent(db, {
    targetType: 'ingestion_candidate',
    targetId: candidateId,
    action: { in: [...OBSERVATION_ACTIONS] }
  })
}

export async function getLatestObservationAuditForListing(
  db: DbClient,
  listingId: string
) {
  return findLatestAuditEvent(db, {
    targetType: 'source_listing',
    targetId: listingId,
    action: {
      in: ['SOURCE_LISTING_OBSERVATION_CHANGED', 'SOURCE_LISTING_REACTIVATED']
    }
  })
}

export function parseResolutionFromAudit(
  afterData: unknown
): ObservationResolution | null {
  const parsed = observationAuditAfterDataSchema.safeParse(afterData)
  return parsed.success ? parsed.data.resolution : null
}

export async function getLatestReviewCaseDecisionAudit(
  db: DbClient,
  reviewCaseId: string
) {
  return findLatestAuditEvent(db, {
    targetType: 'review_case',
    targetId: reviewCaseId,
    action: { in: ['REVIEW_CASE_APPROVED', 'REVIEW_CASE_REJECTED'] }
  })
}

export function reviewCaseDecisionAuditMatchesRequest(
  audit: {
    action: string
    reasonCode: string | null
    reasonNote: string | null
    afterData: unknown
  },
  body: ReviewCaseDecisionBody
): boolean {
  const expectedAction =
    body.decision === 'APPROVE'
      ? 'REVIEW_CASE_APPROVED'
      : 'REVIEW_CASE_REJECTED'

  if (
    audit.action !== expectedAction ||
    audit.reasonCode !== (body.reasonCode ?? null) ||
    audit.reasonNote !== (body.reasonNote ?? null)
  ) {
    return false
  }

  if (body.decision !== 'APPROVE' || !body.propertyId) {
    return true
  }

  if (
    typeof audit.afterData !== 'object' ||
    audit.afterData === null ||
    !('propertyId' in audit.afterData)
  ) {
    return false
  }

  return audit.afterData.propertyId === body.propertyId
}

const PUBLICATION_ACTIONS = [
  'PROPERTY_PUBLISHED',
  'PROPERTY_UNPUBLISHED'
] as const

export async function getLatestPublicationAudit(
  db: DbClient,
  propertyId: string,
  action: (typeof PUBLICATION_ACTIONS)[number]
) {
  return findLatestAuditEvent(db, {
    targetType: 'property',
    targetId: propertyId,
    action
  })
}

export function publicationAuditMatchesRequest(
  audit: {
    action: string
    reasonCode: string | null
    afterData: unknown
  },
  input: {
    action: (typeof PUBLICATION_ACTIONS)[number]
    version: number
    reasonCode?: string
  }
): boolean {
  if (audit.action !== input.action) {
    return false
  }
  if (input.reasonCode && audit.reasonCode !== input.reasonCode) {
    return false
  }
  if (
    typeof audit.afterData !== 'object' ||
    audit.afterData === null ||
    !('requestVersion' in audit.afterData)
  ) {
    return false
  }
  return audit.afterData.requestVersion === input.version
}
