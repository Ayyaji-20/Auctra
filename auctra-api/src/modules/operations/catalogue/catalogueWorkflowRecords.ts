import type {
  WorkflowAuctionRecord,
  WorkflowPropertyRecord,
  WorkflowReviewCaseRecord
} from '../../../dao/catalogueWorkflow.dao'
import type { ReviewCaseSubject } from '../../../interfaces/reviewCaseSubject.interface'
import type {
  ApprovalDotStatus,
  CatalogueWorkflowRow,
  WorkflowBucket,
  WorkflowKind
} from '../../../interfaces/catalogueWorkflow.interface'
import { isPlainObject } from '../../../shared/objects'
import {
  formatAuctionReference,
  formatPropertyReference,
  formatReviewReference
} from '../../../lib/reviewReference'
import { reviewSubjectsFromState } from '../../../schemas/reviewCaseApprovalState'
import { approvalCycleIsInProgress } from '../reviewCases/reviewCaseEditGuard'
import {
  compareByLatestClose,
  websiteStateFromProperty
} from './catalogueVisibility'

/**
 * Builds the current workflow row for every property and auction.
 *
 * Catalogue rows come from stored properties and auctions. Review rows come
 * from open reviews, approved reviews, and reviews an approver rejected.
 * A review the steward rejects, and a review a new crawl returns to draft,
 * stay in the review queue only. Where both describe the same record, the
 * higher priority and most recent event wins.
 * Nothing is written.
 */

type Json = Record<string, unknown>
type WebsiteState = CatalogueWorkflowRow['websiteState']

type WorkflowRecord = {
  row: CatalogueWorkflowRow
  priority: number
  eventAt: number
}

type CaseView = {
  record: WorkflowReviewCaseRecord
  propertyId: string | null
  property: Json
  auction: Json
  propertyState: string | null
  auctionState: string | null
  platform: string
  linkedSourceListingId: string | null
  completed: number
  total: number
  steps: ApprovalDotStatus[]
}

type PropertyView = {
  record: WorkflowPropertyRecord
  bucket: WorkflowBucket
  websiteState: WebsiteState
  bankName: string | null
  platform: string | null
  startsAt: Date | null
  auctionCount: number
  acceptedCase: CaseView | null
}

export type WorkflowSources = {
  properties: WorkflowPropertyRecord[]
  reviewCases: WorkflowReviewCaseRecord[]
  /** Auction ids named by each approved case's approval audit event. */
  approvedAuctionIds: Map<string, Set<string>>
  includeReviews: boolean
}

const ARCHIVED_PRIORITY = 100
const REVIEW_PRIORITY = 50

function iso(date: Date | null | undefined) {
  return date ? date.toISOString() : null
}

function jsonObject(value: unknown): Json {
  return isPlainObject(value) ? value : {}
}

function child(value: unknown, key: string): unknown {
  return isPlainObject(value) ? value[key] : undefined
}

/** Text of a JSON field, like Postgres `->>`. */
function text(value: unknown, key: string): string | null {
  const found = child(value, key)
  if (found === undefined || found === null) return null
  return typeof found === 'string' ? found : JSON.stringify(found)
}

function nonEmpty(value: string | null) {
  return value === null || value === '' ? null : value
}

function candidateSection(
  candidate: WorkflowReviewCaseRecord['candidates'][number],
  key: 'property' | 'auction'
): Json {
  const stored = child(candidate.normalizedData, key)
  const base = stored !== undefined ? stored : child(candidate.rawData, key)
  return {
    ...jsonObject(base),
    ...jsonObject(child(candidate.correctedData, key))
  }
}

function subjectSection(subject: ReviewCaseSubject | undefined) {
  if (!subject) return undefined
  const data = child(subject.snapshotData, 'data')
  return data === undefined ? undefined : jsonObject(data)
}

function currentSubjects(record: WorkflowReviewCaseRecord) {
  try {
    return reviewSubjectsFromState(record.approvalState, record.id).filter(
      (subject) => subject.cycle === record.approvalCycle
    )
  } catch {
    // Unreadable evidence only loses the reviewed snapshot for the list view.
    return []
  }
}

/**
 * Dots in approval order. A rejected case marks the step that rejected it; a
 * rejection by someone acting for every group has no rejected step, so the
 * first step still waiting is shown as the rejected one.
 */
function stepDots(
  steps: WorkflowReviewCaseRecord['approvalSteps'],
  rejected: boolean
): ApprovalDotStatus[] {
  // A Super Admin decides for every group, so their rejection marks them all.
  // When the round was already ended (no rejected step), the Super Admin who
  // ended it is the last decider on record.
  const hasRejectedStep = steps.some((step) => step.status === 'REJECTED')
  if (
    rejected &&
    steps.some(
      (step) =>
        (step.decidedBy?.groupMemberships.length ?? 0) > 0 &&
        (step.status === 'REJECTED' || !hasRejectedStep)
    )
  )
    return steps.map(() => 'REJECTED')
  const dots = [...steps]
    .sort((left, right) => left.level - right.level)
    .map((step): ApprovalDotStatus =>
      step.status === 'APPROVED'
        ? 'APPROVED'
        : step.status === 'REJECTED'
          ? 'REJECTED'
          : 'PENDING'
    )
  if (rejected && !dots.includes('REJECTED')) {
    const waiting = dots.indexOf('PENDING')
    if (waiting >= 0) dots[waiting] = 'REJECTED'
  }
  return dots
}

function toCaseView(record: WorkflowReviewCaseRecord): CaseView | null {
  const candidate = record.candidates[0]
  if (!candidate) return null
  const subjects = currentSubjects(record)
  const property = subjects.find((subject) => subject.kind === 'PROPERTY')
  const auction = subjects.find((subject) => subject.kind === 'AUCTION')
  const steps = record.approvalSteps.filter(
    (step) => step.cycle === record.approvalCycle
  )
  return {
    record,
    propertyId: record.canonicalPropertyId ?? candidate.linkedPropertyId,
    property:
      subjectSection(property) ?? candidateSection(candidate, 'property'),
    auction: subjectSection(auction) ?? candidateSection(candidate, 'auction'),
    propertyState: property?.status ?? null,
    auctionState: auction?.status ?? null,
    platform: candidate.batch.crawlRun.source.code,
    linkedSourceListingId: candidate.linkedSourceListingId,
    completed: steps.filter((step) => step.status === 'APPROVED').length,
    total: steps.length,
    steps: stepDots(
      steps,
      record.status === 'REJECTED' ||
        property?.status === 'REJECTED' ||
        auction?.status === 'REJECTED'
    )
  }
}

/** Orders values ascending with missing values last. */
function compareNullable<T extends number | string>(
  left: T | null,
  right: T | null
) {
  if (left === right) return 0
  if (left === null) return 1
  if (right === null) return -1
  return left < right ? -1 : 1
}

function compareAuctions(
  left: WorkflowAuctionRecord,
  right: WorkflowAuctionRecord
) {
  return (
    compareNullable(
      left.auctionStartsAt?.getTime() ?? null,
      right.auctionStartsAt?.getTime() ?? null
    ) || compareNullable(left.id, right.id)
  )
}

function propertyBucket(record: WorkflowPropertyRecord): WorkflowBucket {
  if (record.status === 'ARCHIVED') return 'archived'
  if (record.status === 'ACTIVE') return 'published'
  return record.unpublishedAt ? 'unpublished' : 'ready'
}

/** The most recently closed approved case for each property. */
function acceptedCases(cases: CaseView[]) {
  const accepted = new Map<string, CaseView>()
  for (const view of cases) {
    if (view.record.status !== 'APPROVED' || !view.propertyId) continue
    const current = accepted.get(view.propertyId)
    if (!current || compareByLatestClose(view.record, current.record) < 0)
      accepted.set(view.propertyId, view)
  }
  return accepted
}

function toPropertyView(
  record: WorkflowPropertyRecord,
  acceptedCase: CaseView | null
): PropertyView {
  const auctions = [...record.auctions].sort(compareAuctions)
  return {
    record,
    bucket: propertyBucket(record),
    websiteState: websiteStateFromProperty(record),
    bankName:
      auctions.find((auction) => auction.bankName !== null)?.bankName ??
      text(acceptedCase?.auction, 'bankName'),
    platform:
      auctions[0]?.sourceListing.source.code ?? acceptedCase?.platform ?? null,
    startsAt:
      auctions.find((auction) => auction.auctionStartsAt)?.auctionStartsAt ??
      null,
    auctionCount: auctions.length,
    acceptedCase
  }
}

function propertyRows(view: PropertyView): WorkflowRecord[] {
  const { record, acceptedCase } = view
  const priority = record.status === 'ARCHIVED' ? ARCHIVED_PRIORITY : 0
  const shared = {
    source: 'catalogue' as const,
    bucket: view.bucket,
    reviewCaseId: acceptedCase?.record.id ?? null,
    propertyId: record.id,
    propertyPublicId: record.publicId,
    propertyReference: formatPropertyReference(record.referenceNumber),
    title: record.title ?? record.addressLine ?? 'Property',
    city: record.city,
    state: record.stateCode,
    propertyType: record.propertyTypeCode,
    approvalCompleted: acceptedCase?.completed ?? 0,
    approvalTotal: acceptedCase?.total ?? 0,
    approvalSteps: acceptedCase?.steps ?? [],
    linkedAuctionCount: view.auctionCount,
    websiteState: view.websiteState,
    updateReady: false
  }
  const property: WorkflowRecord = {
    priority,
    eventAt: record.updatedAt.getTime(),
    row: {
      ...shared,
      id: record.id,
      kind: 'PROPERTY',
      publicId: record.publicId,
      reference: formatPropertyReference(record.referenceNumber),
      bankName: view.bankName,
      platform: view.platform,
      status: null,
      startsAt: iso(view.startsAt),
      reserveAmount: null,
      currency: null,
      updatedAt: record.updatedAt.toISOString()
    }
  }
  const auctions = record.auctions.map((auction): WorkflowRecord => ({
    priority,
    eventAt: auction.updatedAt.getTime(),
    row: {
      ...shared,
      id: auction.id,
      kind: 'AUCTION',
      publicId: auction.publicId,
      reference: formatAuctionReference(auction.referenceNumber),
      bankName: auction.bankName,
      platform: auction.sourceListing.source.code,
      status: auction.status,
      startsAt: iso(auction.auctionStartsAt),
      reserveAmount: auction.reservePrice.toFixed(2),
      currency: auction.currency,
      updatedAt: auction.updatedAt.toISOString()
    }
  }))
  return [property, ...auctions]
}

/** The stored auction a review case refers to, preferring the latest start. */
function matchedAuction(
  view: CaseView,
  property: PropertyView | undefined,
  approvedAuctionIds: Set<string> | undefined
) {
  if (!property) return null
  const sourceAuctionId = nonEmpty(text(view.auction, 'sourceAuctionId'))
  const approved = view.record.status === 'APPROVED'
  const candidates = property.record.auctions.filter(
    (auction) =>
      (sourceAuctionId !== null &&
        auction.sourceAuctionId === sourceAuctionId) ||
      (approved &&
        (property.auctionCount === 1 || approvedAuctionIds?.has(auction.id))) ||
      (sourceAuctionId === null &&
        (auction.sourceListingId === view.linkedSourceListingId ||
          property.auctionCount === 1))
  )
  // Latest start first; an auction without a start date ranks first.
  return (
    candidates.sort((left, right) => compareAuctions(right, left))[0] ?? null
  )
}

function caseBucket(
  view: CaseView,
  property: PropertyView | undefined
): WorkflowBucket | null {
  const { record } = view
  // Rejecting either subject rejects the pair, so both rows are rejected.
  if (
    record.status === 'REJECTED' ||
    view.propertyState === 'REJECTED' ||
    view.auctionState === 'REJECTED'
  )
    return 'rejected'
  if (record.awaitingPublishAt) return 'ready'
  if (record.status === 'OPEN') return 'awaiting'
  return property?.bucket ?? null
}

function caseReference(
  view: CaseView,
  kind: WorkflowKind,
  property: PropertyView | undefined,
  auction: WorkflowAuctionRecord | null
) {
  const review = formatReviewReference(view.record.referenceNumber)
  if (view.record.status !== 'APPROVED' && !view.record.awaitingPublishAt)
    return review
  if (kind === 'PROPERTY')
    return property
      ? formatPropertyReference(property.record.referenceNumber)
      : review
  return auction ? formatAuctionReference(auction.referenceNumber) : review
}

function caseRow(
  view: CaseView,
  kind: WorkflowKind,
  property: PropertyView | undefined,
  auction: WorkflowAuctionRecord | null
): WorkflowRecord | null {
  const { record } = view
  const bucket = caseBucket(view, property)
  if (!bucket) return null
  const stored = property?.record
  const reservePrice = child(view.auction, 'reservePrice')
  const startsAt = text(view.auction, 'auctionStartsAt')
  const approvedOrReady =
    record.status === 'APPROVED' || Boolean(record.awaitingPublishAt)
  return {
    priority: REVIEW_PRIORITY,
    eventAt: record.openedAt.getTime(),
    row: {
      id: (kind === 'PROPERTY' ? stored?.id : auction?.id) ?? record.id,
      kind,
      source: approvedOrReady ? 'catalogue' : 'review',
      bucket,
      publicId:
        (kind === 'PROPERTY' ? stored?.publicId : auction?.publicId) ?? null,
      reviewCaseId: record.id,
      propertyId: stored?.id ?? null,
      propertyPublicId: stored?.publicId ?? null,
      reference: caseReference(view, kind, property, auction),
      propertyReference: stored
        ? formatPropertyReference(stored.referenceNumber)
        : null,
      title:
        nonEmpty(text(view.property, 'title')) ??
        stored?.title ??
        stored?.addressLine ??
        'Property review',
      city:
        text(child(view.property, 'address'), 'city') ?? stored?.city ?? null,
      state:
        text(child(view.property, 'address'), 'state') ??
        stored?.stateCode ??
        null,
      propertyType:
        text(view.property, 'propertyType') ?? stored?.propertyTypeCode ?? null,
      bankName:
        text(view.auction, 'bankName') ??
        auction?.bankName ??
        property?.bankName ??
        null,
      platform: view.platform,
      status: text(view.auction, 'status') ?? auction?.status ?? null,
      startsAt: startsAt ?? iso(auction?.auctionStartsAt),
      reserveAmount:
        text(reservePrice, 'amount') ??
        auction?.reservePrice.toFixed(2) ??
        null,
      currency: text(reservePrice, 'currency') ?? auction?.currency ?? null,
      updatedAt: record.updatedAt.toISOString(),
      approvalCompleted: view.completed,
      approvalTotal: view.total,
      approvalSteps: view.steps,
      linkedAuctionCount: property?.auctionCount ?? (startsAt !== null ? 1 : 0),
      websiteState: property?.websiteState ?? 'NOT_PUBLISHED',
      updateReady: Boolean(record.awaitingPublishAt)
    }
  }
}

/** Steward closed the review. An approver rejection stamps a step REJECTED. */
function stewardClosedReview(view: CaseView) {
  return (
    view.record.status === 'REJECTED' &&
    !view.record.approvalSteps.some((step) => step.status === 'REJECTED')
  )
}

/**
 * A newer crawl returned this round to draft. It stays in the review queue
 * until someone submits it again.
 */
function returnedToDraftByRecrawl(view: CaseView) {
  return (
    view.record.status === 'OPEN' &&
    view.record.recrawlReset &&
    !approvalCycleIsInProgress(view.record)
  )
}

function caseRows(
  view: CaseView,
  property: PropertyView | undefined,
  approvedAuctionIds: Set<string> | undefined
): WorkflowRecord[] {
  if (stewardClosedReview(view) || returnedToDraftByRecrawl(view)) return []
  const approved = view.record.status === 'APPROVED'
  // An approved case describes catalogue records that must exist.
  if (approved && !property) return []
  const auction = matchedAuction(view, property, approvedAuctionIds)
  const rows: WorkflowRecord[] = []
  const propertyRow = caseRow(view, 'PROPERTY', property, auction)
  if (propertyRow) rows.push(propertyRow)
  const describesAuction =
    text(view.auction, 'auctionStartsAt') !== null ||
    text(child(view.auction, 'reservePrice'), 'amount') !== null ||
    nonEmpty(text(view.auction, 'sourceAuctionId')) !== null
  if ((!approved || auction) && describesAuction) {
    const auctionRow = caseRow(view, 'AUCTION', property, auction)
    if (auctionRow) rows.push(auctionRow)
  }
  return rows
}

function recordKey(record: WorkflowRecord) {
  return `${record.row.kind}:${record.row.id}`
}

/** True when `left` should replace `right` for the same property or auction. */
function outranks(left: WorkflowRecord, right: WorkflowRecord) {
  if (left.priority !== right.priority) return left.priority > right.priority
  if (left.eventAt !== right.eventAt) return left.eventAt > right.eventAt
  const leftCase = left.row.reviewCaseId
  const rightCase = right.row.reviewCaseId
  if (leftCase === rightCase || leftCase === null) return false
  return rightCase === null || leftCase > rightCase
}

export function buildWorkflowRecords(
  sources: WorkflowSources
): CatalogueWorkflowRow[] {
  const cases = sources.reviewCases.flatMap((record) => {
    const view = toCaseView(record)
    return view ? [view] : []
  })
  const accepted = acceptedCases(cases)
  const properties = new Map(
    sources.properties.map((record) => [
      record.id,
      toPropertyView(record, accepted.get(record.id) ?? null)
    ])
  )
  const best = new Map<string, WorkflowRecord>()
  const add = (record: WorkflowRecord) => {
    const key = recordKey(record)
    const current = best.get(key)
    if (!current || outranks(record, current)) best.set(key, record)
  }
  for (const property of properties.values())
    propertyRows(property).forEach(add)
  for (const view of cases) {
    const rows = caseRows(
      view,
      view.propertyId ? properties.get(view.propertyId) : undefined,
      sources.approvedAuctionIds.get(view.record.id)
    )
    for (const row of rows)
      if (row.row.source === 'catalogue' || sources.includeReviews) add(row)
  }
  return [...best.values()].map((record) => record.row)
}
