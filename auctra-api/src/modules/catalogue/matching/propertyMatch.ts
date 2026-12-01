import type { MatchProfile } from './profile'

export type MatchDecision =
  'BLOCKED' | 'INSUFFICIENT' | 'LIKELY' | 'POSSIBLE' | 'UNLIKELY'

export type MatchResult = {
  decision: MatchDecision
  score: number
  reasons: string[]
  blockedBy: string[]
}

export const MATCH_CONFIG = {
  weights: {
    borrower: 3,
    owner: 3,
    guarantor: 3,
    addressNumbers: 3,
    coordinates: 3,
    projectFloor: 2,
    addressLine: 2,
    area: 2,
    locality: 1,
    postalCode: 1,
    bank: 1,
    reservePrice: 1,
    emdAmount: 1,
    auctionDay: 1
  },
  identityRules: [
    'borrower',
    'owner',
    'guarantor',
    'addressNumbers',
    'coordinates',
    'projectFloor'
  ],
  nameMatch: 0.85,
  nameBlock: 0.5,
  addressLineMatch: 0.8,
  coordinatesMatchMeters: 100,
  coordinatesBlockMeters: 1000,
  areaMatchRatio: 0.05,
  areaBlockRatio: 0.25,
  amountMatchRatio: 0.01,
  minComparedWeight: 4,
  likelyScore: 0.8,
  possibleScore: 0.6
} as const

type RuleName = keyof typeof MATCH_CONFIG.weights

/** MATCH counts for, MISMATCH against; UNKNOWN (data missing on a side) is left out. */
type Outcome =
  | { kind: 'MATCH'; reason: string }
  | { kind: 'MISMATCH'; block?: string }
  | { kind: 'UNKNOWN' }

const UNKNOWN: Outcome = { kind: 'UNKNOWN' }
const MISMATCH: Outcome = { kind: 'MISMATCH' }

/** Generic company words that would make unrelated firms look alike. */
const NAME_NOISE = new Set([
  'private',
  'limited',
  'company',
  'corporation',
  'and',
  'llp'
])

function nameTokens(name: string): Set<string> {
  return new Set(
    name.split(' ').filter((token) => token && !NAME_NOISE.has(token))
  )
}

/** Share of the shorter name's words found in the other ("abc traders" vs "abc traders limited" = 1). */
export function nameSimilarity(a: string, b: string): number {
  const left = nameTokens(a)
  const right = nameTokens(b)
  const smaller = Math.min(left.size, right.size)
  if (smaller === 0) return 0
  const shared = [...left].filter((token) => right.has(token)).length
  return shared / smaller
}

function compareNames(
  a: string,
  b: string,
  role: string,
  canBlock: boolean
): Outcome {
  if (!a || !b) return UNKNOWN
  const similarity = nameSimilarity(a, b)
  const singleWord = Math.min(nameTokens(a).size, nameTokens(b).size) < 2
  if (similarity >= MATCH_CONFIG.nameMatch) {
    return singleWord ? UNKNOWN : { kind: 'MATCH', reason: `same ${role}` }
  }
  if (similarity < MATCH_CONFIG.nameBlock) {
    return canBlock ? { kind: 'MISMATCH', block: `different ${role}` } : UNKNOWN
  }
  return MISMATCH
}

function compareAddressNumbers(a: Set<string>, b: Set<string>): Outcome {
  if (a.size === 0 || b.size === 0) return UNKNOWN
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a]
  const shared = [...smaller].filter((number) => larger.has(number))
  if (shared.length === smaller.size) {
    return {
      kind: 'MATCH',
      reason: `address numbers match (${shared.join(', ')})`
    }
  }
  if (shared.length === 0) {
    return {
      kind: 'MISMATCH',
      block: `no address numbers in common (${[...a].join(', ')} vs ${[...b].join(', ')})`
    }
  }
  return MISMATCH
}

function metersBetween(
  a: NonNullable<MatchProfile['coordinates']>,
  b: NonNullable<MatchProfile['coordinates']>
): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const dLat = radians(b.lat - a.lat)
  const dLon = radians(b.lon - a.lon)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) *
      Math.cos(radians(b.lat)) *
      Math.sin(dLon / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h))
}

function compareCoordinates(a: MatchProfile, b: MatchProfile): Outcome {
  if (!a.coordinates || !b.coordinates) return UNKNOWN
  const meters = Math.round(metersBetween(a.coordinates, b.coordinates))
  if (meters <= MATCH_CONFIG.coordinatesMatchMeters) {
    return { kind: 'MATCH', reason: `${meters} m apart` }
  }
  if (meters > MATCH_CONFIG.coordinatesBlockMeters) {
    return {
      kind: 'MISMATCH',
      block: `${(meters / 1000).toFixed(1)} km apart`
    }
  }
  return MISMATCH
}

function compareProjectFloor(a: MatchProfile, b: MatchProfile): Outcome {
  if (!a.projectName || !b.projectName || !a.floor || !b.floor) return UNKNOWN
  return a.projectName === b.projectName && a.floor === b.floor
    ? { kind: 'MATCH', reason: 'same project and floor' }
    : MISMATCH
}

function compareAddressLine(a: string, b: string): Outcome {
  if (!a || !b) return UNKNOWN
  const left = new Set(a.split(' '))
  const right = new Set(b.split(' '))
  const shared = [...left].filter((word) => right.has(word)).length
  const dice = (2 * shared) / (left.size + right.size)
  return dice >= MATCH_CONFIG.addressLineMatch
    ? { kind: 'MATCH', reason: 'similar address line' }
    : MISMATCH
}

function relativeDifference(a: number, b: number): number {
  return Math.abs(a - b) / Math.max(a, b)
}

function compareArea(a: MatchProfile, b: MatchProfile): Outcome {
  const kinds = [
    ['landAreaSqFt', 'area'],
    ['builtUpAreaSqFt', 'built-up area'],
    ['carpetAreaSqFt', 'carpet area']
  ] as const
  for (const [key, label] of kinds) {
    const left = a[key]
    const right = b[key]
    if (left == null || right == null) continue
    const difference = relativeDifference(left, right)
    const percent = Math.round(difference * 100)
    if (difference <= MATCH_CONFIG.areaMatchRatio) {
      return { kind: 'MATCH', reason: `${label} within ${percent}%` }
    }
    if (difference > MATCH_CONFIG.areaBlockRatio) {
      return { kind: 'MISMATCH', block: `${label} differs by ${percent}%` }
    }
    return MISMATCH
  }
  return UNKNOWN
}

function compareEqual(a: string, b: string, reason: string): Outcome {
  if (!a || !b) return UNKNOWN
  return a === b ? { kind: 'MATCH', reason } : MISMATCH
}

function compareBank(a: MatchProfile, b: MatchProfile): Outcome {
  if (a.branchIfsc && b.branchIfsc) {
    return compareEqual(a.branchIfsc, b.branchIfsc, 'same bank branch')
  }
  return compareEqual(a.bankName, b.bankName, 'same bank')
}

/** Auction details change on re-auction, so a difference is not evidence against. */
function comparePositiveOnly(matches: boolean, reason: string): Outcome {
  return matches ? { kind: 'MATCH', reason } : UNKNOWN
}

function sameAmount(a: number | null, b: number | null): boolean {
  return (
    a != null &&
    b != null &&
    relativeDifference(a, b) <= MATCH_CONFIG.amountMatchRatio
  )
}

function evaluateRules(
  a: MatchProfile,
  b: MatchProfile
): Record<RuleName, Outcome> {
  return {
    borrower: compareNames(a.borrowerName, b.borrowerName, 'borrower', true),
    owner: compareNames(a.ownerName, b.ownerName, 'owner', true),
    guarantor: compareNames(
      a.guarantorName,
      b.guarantorName,
      'guarantor',
      false
    ),
    addressNumbers: compareAddressNumbers(a.addressNumbers, b.addressNumbers),
    coordinates: compareCoordinates(a, b),
    projectFloor: compareProjectFloor(a, b),
    addressLine: compareAddressLine(a.addressLine, b.addressLine),
    area: compareArea(a, b),
    locality: compareEqual(a.locality, b.locality, 'same locality'),
    postalCode: compareEqual(a.postalCode, b.postalCode, 'same postal code'),
    bank: compareBank(a, b),
    reservePrice: comparePositiveOnly(
      sameAmount(a.reservePrice, b.reservePrice),
      'same reserve price'
    ),
    emdAmount: comparePositiveOnly(
      sameAmount(a.emdAmount, b.emdAmount),
      'same EMD'
    ),
    auctionDay: comparePositiveOnly(
      Boolean(a.auctionDay) && a.auctionDay === b.auctionDay,
      'same auction date'
    )
  }
}

function decide(
  score: number,
  comparedWeight: number,
  identityMatched: boolean,
  blocked: boolean
): MatchDecision {
  if (blocked) return 'BLOCKED'
  if (comparedWeight < MATCH_CONFIG.minComparedWeight) return 'INSUFFICIENT'
  if (score >= MATCH_CONFIG.likelyScore && identityMatched) return 'LIKELY'
  if (score >= MATCH_CONFIG.possibleScore) return 'POSSIBLE'
  return 'UNLIKELY'
}

/**
 * Judges two listings on the fields both sides have. Missing fields are skipped;
 * a strong contradiction (different borrower, plot number, location) blocks the match.
 */
export function compareProfiles(a: MatchProfile, b: MatchProfile): MatchResult {
  const reasons: string[] = []
  const blockedBy: string[] = []
  let comparedWeight = 0
  let matchedWeight = 0
  let identityMatched = false

  for (const [rule, outcome] of Object.entries(evaluateRules(a, b)) as Array<
    [RuleName, Outcome]
  >) {
    if (outcome.kind === 'UNKNOWN') continue
    const weight = MATCH_CONFIG.weights[rule]
    comparedWeight += weight
    if (outcome.kind === 'MATCH') {
      matchedWeight += weight
      reasons.push(outcome.reason)
      if ((MATCH_CONFIG.identityRules as readonly string[]).includes(rule)) {
        identityMatched = true
      }
    } else if (outcome.block) {
      blockedBy.push(outcome.block)
    }
  }

  const score =
    comparedWeight === 0
      ? 0
      : Math.round((matchedWeight / comparedWeight) * 100) / 100
  return {
    decision: decide(
      score,
      comparedWeight,
      identityMatched,
      blockedBy.length > 0
    ),
    score,
    reasons,
    blockedBy
  }
}
