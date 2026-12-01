import type { NewsletterJobContext } from '../../interfaces/newsletter.interface'
import {
  findNewsletterCriteriaBySubscriptionId,
  findRecentNewsletterDeliveries
} from '../../dao/newsletter.dao'
import {
  searchPropertiesOnReplica,
  type MatchedPropertyCandidate
} from '../../dao/newsletterPropertySearch.dao'
import { generatePropertyFingerprint } from '../../lib/propertyFingerprint'
import { addDays } from '../../shared/dates'
import { NEWSLETTER_CONFIG } from '../../config/newsletter'
import { storedNewsletterCriterionFilterSchema } from '../../schemas/newsletter'

export type NewsletterMatchingResult = {
  matchedProperties: MatchedPropertyCandidate[]
  matchedCount: number
  selectedCount: number
}

export async function matchPropertiesForSubscription(
  context: NewsletterJobContext,
  subscriptionId: string
): Promise<NewsletterMatchingResult> {
  const criteria = await findNewsletterCriteriaBySubscriptionId(
    context.db,
    subscriptionId
  )
  const enabledCriteria = criteria.filter((c) => c.status === 'ENABLED')

  if (enabledCriteria.length === 0) {
    return {
      matchedProperties: [],
      matchedCount: 0,
      selectedCount: 0
    }
  }

  // 1. Query delivery history from PRIMARY database to avoid replica lag
  const lookbackCutoff = addDays(
    new Date(),
    -NEWSLETTER_CONFIG.repeatDeliveryLookbackDays
  )
  const recentDeliveries = await findRecentNewsletterDeliveries(
    context.db,
    subscriptionId,
    lookbackCutoff
  )

  const deliveryFingerprintMap = new Map<string, string>()
  for (const delivery of recentDeliveries) {
    deliveryFingerprintMap.set(delivery.propertyId, delivery.contentFingerprint)
  }

  // 2. Query Read Replica for each criterion
  const candidateMap = new Map<string, MatchedPropertyCandidate>()
  for (const criterion of enabledCriteria) {
    const parsed = storedNewsletterCriterionFilterSchema.safeParse(
      criterion.filters
    )
    if (!parsed.success) {
      context.log.warn(
        {
          subscriptionId,
          criterionId: criterion.id,
          issues: parsed.error.issues
        },
        'skipping newsletter criterion with invalid stored filters'
      )
      continue
    }
    const properties = await searchPropertiesOnReplica(
      context.replica,
      parsed.data,
      25
    )
    for (const prop of properties) {
      if (!candidateMap.has(prop.publicId)) {
        candidateMap.set(prop.publicId, prop)
      }
    }
  }

  const allCandidates = Array.from(candidateMap.values())
  const totalMatchedCount = allCandidates.length

  // 3. Repeat-property suppression with content fingerprint check
  const eligibleProperties: MatchedPropertyCandidate[] = []
  for (const prop of allCandidates) {
    const currentFingerprint = generatePropertyFingerprint({
      publicSnapshotVersion: prop.publicSnapshotVersion,
      reservePrice: prop.reservePrice ? String(prop.reservePrice) : null,
      auctionStartsAt: prop.auctionStartsAt,
      status: prop.status
    })

    const previousFingerprint = deliveryFingerprintMap.get(prop.publicId)
    if (previousFingerprint && previousFingerprint === currentFingerprint) {
      // Unchanged duplicate: suppress from this newsletter
      continue
    }

    eligibleProperties.push(prop)
  }

  // 4. Sort deterministically: earliest auctionStartsAt first, then publicId
  eligibleProperties.sort((a, b) => {
    if (a.auctionStartsAt && b.auctionStartsAt) {
      const diff = a.auctionStartsAt.getTime() - b.auctionStartsAt.getTime()
      if (diff !== 0) return diff
    } else if (a.auctionStartsAt && !b.auctionStartsAt) {
      return -1
    } else if (!a.auctionStartsAt && b.auctionStartsAt) {
      return 1
    }
    return a.publicId.localeCompare(b.publicId)
  })

  // 5. Select top 5 for MVP (or fewer if fewer available)
  const selected = eligibleProperties.slice(
    0,
    NEWSLETTER_CONFIG.maxPropertiesPerNewsletter
  )

  return {
    matchedProperties: selected,
    matchedCount: totalMatchedCount,
    selectedCount: selected.length
  }
}
