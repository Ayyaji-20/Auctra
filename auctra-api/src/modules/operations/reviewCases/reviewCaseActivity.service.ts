import type { Prisma } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  findReviewActivity,
  countReviewActivity
} from '../../../dao/reviewCaseActivity.dao'
import type {
  ReviewActivityKind,
  ReviewActivityItemOut,
  ReviewActivityPageOut
} from '../../../interfaces/reviewCaseActivity.interface'
import { BadRequestError } from '../../../http/errors'
import {
  cursorWhereDesc,
  decodeCursor,
  pageFromRows
} from '../../../http/pagination'
import { isPlainObject } from '../../../shared/objects'
import { asEffectiveRecord } from '../../../schemas/effectiveRecord'
import { reviewSubjectsFromState } from '../../../schemas/reviewCaseApprovalState'
import { computeCorrectionFieldDiff } from '../candidates/candidateEffectiveData'
import {
  loadReviewCaseOrThrow,
  type LoadedReviewCase
} from './reviewCaseQuery.service'

/** Workflow steps a person can act on. Intake and draft bookkeeping stay in the audit log. */
const CASE_ACTIONS = [
  'REVIEW_CASE_SUBMITTED_FOR_APPROVAL',
  'REVIEW_CASE_APPROVAL_RESET',
  'REVIEW_CASE_APPROVED',
  'REVIEW_CASE_REJECTED',
  'REVIEW_CASE_SENT_BACK',
  'REVIEW_CASE_CHANGES_REQUESTED',
  'REVIEW_CASE_AWAITING_PUBLISH'
]
const SCOPED_ACTIONS = [
  'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED',
  'REVIEW_CASE_SUBJECT_REJECTED',
  'REVIEW_CASE_SUBJECT_APPROVAL_RETAINED'
]
// A subject decision also closes or reopens the case, which writes a second
// audit row for the same request. The subject row is the one to show.
const ECHOED_BY_SUBJECT_DECISION = [
  'REVIEW_CASE_REJECTED',
  'REVIEW_CASE_CHANGES_REQUESTED'
]
const STEP_ACTIONS = [
  'REVIEW_CASE_STEP_APPROVED',
  'REVIEW_CASE_STEP_REJECTED',
  'REVIEW_CASE_PAIR_STEP_APPROVED',
  'REVIEW_CASE_PAIR_STEP_CARRIED_FORWARD'
]

function reviewActivityWhere(
  reviewCase: LoadedReviewCase,
  kind: ReviewActivityKind,
  echoedRequestIds: string[]
): Prisma.AuditEventWhereInput {
  const matches: Prisma.AuditEventWhereInput = {
    OR: [
      {
        targetType: 'review_case',
        targetId: reviewCase.id,
        OR: [
          { action: { in: CASE_ACTIONS } },
          {
            action: { in: SCOPED_ACTIONS },
            OR: [
              { afterData: { path: ['subjectKind'], equals: kind } },
              { afterData: { path: ['kind'], equals: kind } },
              {
                afterData: {
                  path: ['affectedSubjects'],
                  array_contains: [kind]
                }
              }
            ]
          },
          {
            action: 'REVIEW_CASE_DRAFT_UPDATED',
            afterData: { path: ['kind'], equals: kind }
          }
        ]
      },
      {
        targetType: 'review_case_approval_step',
        targetId: { in: reviewCase.approvalSteps.map((step) => step.id) },
        action: { in: STEP_ACTIONS },
        OR: [
          {
            afterData: {
              path: ['approvedSubjectKinds'],
              array_contains: [kind]
            }
          },
          { NOT: { action: 'REVIEW_CASE_PAIR_STEP_APPROVED' } }
        ]
      }
    ]
  }
  if (echoedRequestIds.length === 0) return matches
  return {
    AND: [
      matches,
      {
        NOT: {
          action: { in: ECHOED_BY_SUBJECT_DECISION },
          requestId: { in: echoedRequestIds }
        }
      }
    ]
  }
}

function object(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {}
}
function checksums(value: Record<string, unknown>) {
  return new Set(
    Array.isArray(value.documentChecksums)
      ? value.documentChecksums.filter(
          (item): item is string => typeof item === 'string'
        )
      : []
  )
}

function reviewActivityItem(
  row: Awaited<ReturnType<typeof findReviewActivity>>[number],
  reviewCase: LoadedReviewCase
): ReviewActivityItemOut {
  const before = object(row.beforeData)
  const after = object(row.afterData)
  const scope =
    after.subjectKind === 'PROPERTY' || after.subjectKind === 'AUCTION'
      ? after.subjectKind
      : after.kind === 'PROPERTY' || after.kind === 'AUCTION'
        ? after.kind
        : 'CASE'
  const step = reviewCase.approvalSteps.find((item) => item.id === row.targetId)
  const subject =
    typeof after.subjectId === 'string'
      ? reviewSubjectsFromState(reviewCase.approvalState, reviewCase.id).find(
          (item) => item.id === after.subjectId
        )
      : undefined
  const previous = object(before.snapshotData)
  const current = object(after.snapshotData)
  const hasComparison =
    scope !== 'CASE' &&
    isPlainObject(previous.data) &&
    isPlainObject(current.data)
  const key = scope === 'PROPERTY' ? 'property' : 'auction'
  const beforeDocuments = checksums(previous)
  const afterDocuments = checksums(current)
  return {
    id: row.id,
    action: row.action,
    scope,
    cycle:
      typeof after.cycle === 'number'
        ? after.cycle
        : (step?.cycle ?? subject?.cycle ?? null),
    createdAt: row.createdAt.toISOString(),
    actorName: row.actorUser?.displayName ?? null,
    groupName: step?.group.name ?? null,
    reasonNote: row.reasonNote,
    changes: hasComparison
      ? computeCorrectionFieldDiff(
          asEffectiveRecord({ [key]: previous.data }),
          asEffectiveRecord({ [key]: current.data })
        )
      : [],
    documents: hasComparison
      ? {
          added: [...afterDocuments].filter(
            (item) => !beforeDocuments.has(item)
          ).length,
          removed: [...beforeDocuments].filter(
            (item) => !afterDocuments.has(item)
          ).length
        }
      : null
  }
}

export async function reviewActivityPage(
  fastify: FastifyInstance,
  reviewCase: LoadedReviewCase,
  kind: ReviewActivityKind,
  options: { cursor?: string; limit?: number } = {}
): Promise<ReviewActivityPageOut> {
  const limit = options.limit ?? 20
  const echoes = await fastify.prisma.auditEvent.findMany({
    where: {
      targetType: 'review_case',
      targetId: reviewCase.id,
      action: {
        in: [
          'REVIEW_CASE_SUBJECT_REJECTED',
          'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED'
        ]
      }
    },
    distinct: ['requestId'],
    select: { requestId: true }
  })
  const where = reviewActivityWhere(
    reviewCase,
    kind,
    echoes.map((row) => row.requestId)
  )
  let cursorWhere: Prisma.AuditEventWhereInput = {}
  if (options.cursor) {
    const cursor = decodeCursor(options.cursor)
    if (!z.string().uuid().safeParse(cursor.id).success)
      throw new BadRequestError('Invalid cursor', 'INVALID_CURSOR')
    cursorWhere = cursorWhereDesc('createdAt', cursor)
  }
  const [rows, total] = await Promise.all([
    findReviewActivity(
      fastify.prisma,
      { AND: [where, cursorWhere] },
      limit + 1
    ),
    countReviewActivity(fastify.prisma, where)
  ])
  const { page, nextCursor } = pageFromRows(rows, limit, (row) => ({
    sortValue: row.createdAt.toISOString(),
    id: row.id
  }))
  return {
    items: page.map((row) => reviewActivityItem(row, reviewCase)),
    total,
    nextCursor
  }
}

export async function getReviewCaseActivity(
  fastify: FastifyInstance,
  id: string,
  kind: ReviewActivityKind,
  options: { cursor?: string; limit?: number }
) {
  const reviewCase = await loadReviewCaseOrThrow(fastify, id)
  return reviewActivityPage(fastify, reviewCase, kind, options)
}
