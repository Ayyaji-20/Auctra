import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'
import type { ReviewCaseSubject } from '../interfaces/reviewCaseSubject.interface'
import {
  reviewApprovalState,
  reviewSubjectsFromState,
  storedReviewSubjectSchema
} from '../schemas/reviewCaseApprovalState'

type NewReviewSubject = Pick<
  ReviewCaseSubject,
  | 'reviewCaseId'
  | 'cycle'
  | 'kind'
  | 'subjectKey'
  | 'snapshotData'
  | 'contentHash'
> &
  Partial<Pick<ReviewCaseSubject, 'id' | 'status' | 'revision'>>

export async function createReviewCaseSubject(
  db: DbClient,
  data: NewReviewSubject
) {
  const row = await db.reviewCase.findUnique({
    where: { id: data.reviewCaseId },
    select: { approvalState: true }
  })
  if (!row) return null
  const current = reviewSubjectsFromState(row.approvalState, data.reviewCaseId)
  if (
    current.some((item) => item.cycle === data.cycle && item.kind === data.kind)
  )
    return null
  const now = new Date()
  const subject = storedReviewSubjectSchema.parse({
    ...data,
    id: data.id ?? randomUUID(),
    status: data.status ?? 'PENDING',
    revision: data.revision ?? 1,
    createdAt: now,
    updatedAt: now
  })
  const changed = await replaceState(db, data.reviewCaseId, row.approvalState, [
    ...current,
    subject
  ])
  return changed.count === 1 ? subject : null
}

function replaceState(
  db: DbClient,
  id: string,
  previous: Prisma.JsonValue,
  subjects: ReviewCaseSubject[]
) {
  return db.reviewCase.updateMany({
    where: {
      id,
      approvalState: {
        equals:
          previous === null
            ? Prisma.DbNull
            : (previous as Prisma.InputJsonValue)
      }
    },
    data: { approvalState: reviewApprovalState(subjects) }
  })
}

export async function findAcceptedReviewSubject(
  db: DbClient,
  input: {
    canonicalPropertyId: string
    subjectKey: string
    contentHash: string
    kind: ReviewCaseSubject['kind']
  }
) {
  const cases = await db.reviewCase.findMany({
    where: {
      canonicalPropertyId: input.canonicalPropertyId,
      status: 'APPROVED',
      approvalState: {
        path: ['subjects'],
        array_contains: [
          {
            kind: input.kind,
            subjectKey: input.subjectKey,
            contentHash: input.contentHash,
            status: 'APPROVED'
          }
        ]
      }
    },
    select: { id: true, approvalCycle: true, approvalState: true }
  })
  const accepted = cases.flatMap((row) =>
    reviewSubjectsFromState(row.approvalState, row.id)
      .filter(
        (subject) =>
          subject.kind === input.kind &&
          subject.subjectKey === input.subjectKey &&
          subject.contentHash === input.contentHash &&
          subject.status === 'APPROVED'
      )
      .map((subject) => ({
        ...subject,
        reviewCase: { approvalCycle: row.approvalCycle }
      }))
  )
  return (
    accepted.sort(
      (left, right) =>
        right.createdAt.getTime() - left.createdAt.getTime() ||
        right.id.localeCompare(left.id)
    )[0] ?? null
  )
}

export async function findReviewCaseSubjectsForCycle(
  db: DbClient,
  reviewCaseId: string,
  cycle: number
) {
  const row = await db.reviewCase.findUnique({
    where: { id: reviewCaseId },
    select: { approvalState: true }
  })
  return reviewSubjectsFromState(row?.approvalState, reviewCaseId)
    .filter((item) => item.cycle === cycle)
    .sort((left, right) =>
      left.kind === right.kind ? 0 : left.kind === 'PROPERTY' ? -1 : 1
    )
}

/** Newest subject of each kind from rounds before this cycle (what was sent back). */
export async function findPreviousReviewCaseSubjects(
  db: DbClient,
  reviewCaseId: string,
  cycle: number
) {
  const row = await db.reviewCase.findUnique({
    where: { id: reviewCaseId },
    select: { approvalState: true }
  })
  const earlier = reviewSubjectsFromState(
    row?.approvalState,
    reviewCaseId
  ).filter((item) => item.cycle < cycle)
  return (['PROPERTY', 'AUCTION'] as const).flatMap((kind) => {
    const latest = earlier
      .filter((item) => item.kind === kind)
      .sort((left, right) => right.cycle - left.cycle)[0]
    return latest ? [latest] : []
  })
}

async function updateSubjects(
  db: DbClient,
  expected: ReviewCaseSubject[],
  change: (subject: ReviewCaseSubject) => ReviewCaseSubject
) {
  if (!expected.length) return { count: 0 }
  const caseId = expected[0]!.reviewCaseId
  if (expected.some((item) => item.reviewCaseId !== caseId)) return { count: 0 }
  const row = await db.reviewCase.findUnique({
    where: { id: caseId },
    select: { approvalState: true }
  })
  if (!row) return { count: 0 }
  const current = reviewSubjectsFromState(row.approvalState, caseId)
  const matches = expected.every((item) =>
    current.some(
      (stored) =>
        stored.id === item.id &&
        stored.cycle === item.cycle &&
        stored.kind === item.kind &&
        stored.revision === item.revision &&
        stored.contentHash === item.contentHash &&
        stored.status === item.status
    )
  )
  if (!matches) return { count: 0 }
  const ids = new Set(expected.map((item) => item.id))
  const changed = await replaceState(
    db,
    caseId,
    row.approvalState,
    current.map((item) => (ids.has(item.id) ? change(item) : item))
  )
  return { count: changed.count === 1 ? expected.length : 0 }
}

export function updateEditableReviewCaseSubject(
  db: DbClient,
  subject: ReviewCaseSubject,
  data: { snapshotData: Prisma.InputJsonObject; contentHash: string }
) {
  if (!['PENDING', 'CHANGES_REQUESTED', 'APPROVED'].includes(subject.status))
    return Promise.resolve({ count: 0 })
  return updateSubjects(db, [subject], (stored) => ({
    ...stored,
    ...data,
    snapshotData: JSON.parse(
      JSON.stringify(data.snapshotData)
    ) as Prisma.JsonValue,
    status: stored.status === 'APPROVED' ? 'PENDING' : stored.status,
    revision: stored.revision + 1,
    updatedAt: new Date()
  }))
}

export function approvePendingPairSubjects(
  db: DbClient,
  reviewCaseId: string,
  cycle: number,
  subjects: ReviewCaseSubject[]
) {
  return updateSubjects(
    db,
    subjects.filter(
      (item) =>
        item.status === 'PENDING' &&
        item.reviewCaseId === reviewCaseId &&
        item.cycle === cycle
    ),
    (item) => ({ ...item, status: 'APPROVED', updatedAt: new Date() })
  )
}

export function decideReviewSubjectsByRevision(
  db: DbClient,
  subjects: ReviewCaseSubject[],
  status: 'REJECTED' | 'CHANGES_REQUESTED'
) {
  return updateSubjects(
    db,
    subjects.filter((item) =>
      (status === 'REJECTED'
        ? ['PENDING', 'APPROVED', 'CHANGES_REQUESTED']
        : ['PENDING', 'APPROVED']
      ).includes(item.status)
    ),
    (item) => ({ ...item, status, updatedAt: new Date() })
  )
}
