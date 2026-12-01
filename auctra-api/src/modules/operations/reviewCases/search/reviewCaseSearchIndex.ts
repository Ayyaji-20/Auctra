import type { Client } from '@elastic/elasticsearch'
import { env } from '../../../../config/env'

export const reviewCaseSearchMappings = {
  properties: {
    reviewCaseId: { type: 'keyword' },
    reviewReference: { type: 'keyword' },
    reviewSubjectKey: {
      type: 'text',
      fields: { keyword: { type: 'keyword' } }
    },
    status: { type: 'keyword' },
    caseType: { type: 'keyword' },
    catalogueActionIntent: { type: 'keyword' },
    canonicalPropertyId: { type: 'keyword' },
    recrawlReset: { type: 'boolean' },
    awaitingPublish: { type: 'boolean' },
    version: { type: 'integer' },
    openedAt: { type: 'date' },
    contributionCount: { type: 'integer' },
    queuedContributionCount: { type: 'integer' },
    hasConflicts: { type: 'boolean' },
    primarySourceCode: { type: 'keyword' },
    primaryObservedAt: { type: 'date' },
    propertyTitle: { type: 'text', index: false },
    propertyType: { type: 'keyword' },
    city: { type: 'keyword' },
    state: { type: 'keyword', index: false },
    addressLine: { type: 'text', index: false },
    bankName: { type: 'text', fields: { keyword: { type: 'keyword' } } },
    auctionStartsAt: { type: 'date' },
    auctionEndsAt: { type: 'date', index: false },
    reservePrice: { type: 'keyword', index: false },
    currency: { type: 'keyword', index: false },
    sourceRecordId: { type: 'keyword', index: false },
    blockingCount: { type: 'integer', index: false },
    warningCount: { type: 'integer', index: false },
    hasPossibleDuplicate: { type: 'boolean' },
    primaryCandidateStatus: { type: 'keyword' },
    hasRequestedChanges: { type: 'boolean' },
    hasCanonicalProperty: { type: 'boolean' },
    hasApprovalSteps: { type: 'boolean' },
    overallApproval: {
      properties: {
        completed: { type: 'integer', index: false },
        total: { type: 'integer', index: false }
      }
    },
    hasWarnings: { type: 'boolean' },
    hasBlockingIssues: { type: 'boolean' },
    sourceId: { type: 'keyword' },
    identityFingerprint: { type: 'keyword' },
    pendingGroupIds: { type: 'keyword' },
    lastCorrectedByUserId: { type: 'keyword' },
    searchText: { type: 'text' }
  }
} as const

export function reviewCaseSearchIndexName(): string {
  return env.ELASTICSEARCH_REVIEW_CASES_INDEX
}

export async function ensureReviewCaseIndex(client: Client): Promise<void> {
  const aliasName = reviewCaseSearchIndexName()
  const initialIndex = `${aliasName}_v1`

  const aliasExists = await client.indices.existsAlias({ name: aliasName })

  if (!aliasExists) {
    const concreteExists = await client.indices.exists({ index: aliasName })
    if (concreteExists) {
      // Legacy: It's a concrete index without an alias. Just put mapping for now.
      await client.indices.putMapping({
        index: aliasName,
        properties: reviewCaseSearchMappings.properties
      })
      return
    }

    const v1Exists = await client.indices.exists({ index: initialIndex })
    if (!v1Exists) {
      await client.indices.create({
        index: initialIndex,
        settings: { number_of_replicas: 0 },
        mappings: reviewCaseSearchMappings
      })
    }
    await client.indices.putAlias({
      index: initialIndex,
      name: aliasName
    })
  } else {
    // Alias exists. We can optionally update the mapping of the underlying indices.
    await client.indices.putMapping({
      index: aliasName,
      properties: reviewCaseSearchMappings.properties
    })
  }
}
