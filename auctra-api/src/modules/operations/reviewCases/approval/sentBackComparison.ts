import type { Prisma } from '@prisma/client'
import type { DbClient } from '../../../../infra/db'
import { findSubjectComparisonAuditEvents } from '../../../../dao/auditEvent.dao'
import { findPreviousReviewCaseSubjects } from '../../../../dao/reviewCaseSubject.dao'
import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'
import { canonicalRequestHash } from '../../../../shared/canonicalHash'
import { isPlainObject } from '../../../../shared/objects'

type ComparisonEvent = {
  action: string
  beforeData: unknown
  afterData: unknown
}

export function sentBackComparisonSubjects(
  previous: ReviewCaseSubject[],
  events: ComparisonEvent[]
): ReviewCaseSubject[] {
  return previous.flatMap((subject) => {
    const key = subject.kind === 'PROPERTY' ? 'property' : 'auction'
    const returned = events.find(
      (event) =>
        event.action === 'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED' &&
        isPlainObject(event.afterData) &&
        event.afterData.cycle === subject.cycle
    )
    if (
      !returned ||
      !isPlainObject(returned.beforeData) ||
      !isPlainObject(returned.beforeData.subjects)
    )
      return []
    const reference = returned.beforeData.subjects[key]
    if (
      !isPlainObject(reference) ||
      reference.id !== subject.id ||
      typeof reference.contentHash !== 'string' ||
      !Number.isInteger(reference.revision)
    )
      return []
    const matches = (snapshot: unknown) =>
      isPlainObject(snapshot) &&
      canonicalRequestHash(snapshot) === reference.contentHash
    const recorded = Array.isArray(returned.beforeData.subjectSnapshots)
      ? returned.beforeData.subjectSnapshots.find(
          (item) =>
            isPlainObject(item) &&
            item.id === subject.id &&
            matches(item.snapshotData)
        )
      : undefined
    const edited = events.find(
      (event) =>
        event.action === 'REVIEW_CASE_DRAFT_UPDATED' &&
        isPlainObject(event.beforeData) &&
        event.beforeData.subjectId === subject.id &&
        event.beforeData.contentHash === reference.contentHash &&
        matches(event.beforeData.snapshotData)
    )
    const snapshot = isPlainObject(recorded)
      ? recorded.snapshotData
      : matches(subject.snapshotData)
        ? subject.snapshotData
        : edited && isPlainObject(edited.beforeData)
          ? edited.beforeData.snapshotData
          : null
    if (!matches(snapshot)) return []
    return [
      {
        ...subject,
        revision: reference.revision as number,
        contentHash: reference.contentHash,
        snapshotData: snapshot as Prisma.JsonValue
      }
    ]
  })
}

export async function findSentBackComparisonSubjects(
  db: DbClient,
  reviewCaseId: string,
  cycle: number
) {
  const previous = await findPreviousReviewCaseSubjects(db, reviewCaseId, cycle)
  if (!previous.length) return []
  const events = await findSubjectComparisonAuditEvents(
    db,
    reviewCaseId,
    cycle - 1,
    previous.map((subject) => subject.id)
  )
  return sentBackComparisonSubjects(previous, events)
}
