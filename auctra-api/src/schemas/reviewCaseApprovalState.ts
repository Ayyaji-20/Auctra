import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import type { ReviewCaseSubject } from '../interfaces/reviewCaseSubject.interface'

export const storedReviewSubjectSchema = z
  .object({
    id: z.string().uuid(),
    reviewCaseId: z.string().uuid(),
    cycle: z.number().int().positive(),
    kind: z.enum(['PROPERTY', 'AUCTION']),
    subjectKey: z
      .string()
      .min(1)
      .refine((value) => value === value.trim() && value.trim().length > 0),
    status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CHANGES_REQUESTED']),
    revision: z.number().int().positive(),
    snapshotData: z
      .json()
      .refine(
        (value) =>
          value !== null && typeof value === 'object' && !Array.isArray(value)
      ),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/),
    createdAt: z.coerce.date(),
    updatedAt: z.coerce.date()
  })
  .strict()

const stateSchema = z
  .object({
    version: z.literal(1),
    subjects: z.array(storedReviewSubjectSchema)
  })
  .strict()
  .superRefine((state, ctx) => {
    const ids = new Set<string>()
    const rounds = new Set<string>()
    for (const subject of state.subjects) {
      const key = subject.cycle + ':' + subject.kind
      if (ids.has(subject.id) || rounds.has(key))
        ctx.addIssue({ code: 'custom', message: 'Duplicate review evidence' })
      ids.add(subject.id)
      rounds.add(key)
    }
  })

export function reviewSubjectsFromState(
  value: unknown,
  reviewCaseId?: string
): ReviewCaseSubject[] {
  if (value === null || value === undefined) return []
  const state = stateSchema.parse(value)
  if (
    reviewCaseId &&
    state.subjects.some((subject) => subject.reviewCaseId !== reviewCaseId)
  )
    throw new Error('Review evidence belongs to another case')
  return state.subjects
}

export function reviewApprovalState(
  subjects: ReviewCaseSubject[]
): Prisma.InputJsonObject {
  const state = JSON.parse(
    JSON.stringify({ version: 1, subjects })
  ) as Prisma.InputJsonObject
  reviewSubjectsFromState(state)
  return state
}
