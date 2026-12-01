import type { Prisma, PrismaClient } from '@prisma/client'
import type { ReviewCaseSubject } from '../../src/interfaces/reviewCaseSubject.interface'
import { createReviewCaseSubject } from '../../src/dao/reviewCaseSubject.dao'
import { reviewSubjectsFromState } from '../../src/schemas/reviewCaseApprovalState'

type Where = Partial<
  Pick<ReviewCaseSubject, 'id' | 'reviewCaseId' | 'cycle' | 'kind' | 'status'>
>
type Patch = Partial<
  Pick<
    ReviewCaseSubject,
    'status' | 'snapshotData' | 'contentHash' | 'revision'
  >
>

// Test-only direct edits exercise missing/corrupted persisted evidence without bypasses in production.
export function subjectStore(db: PrismaClient) {
  async function rows(where: Where = {}) {
    const cases = await db.reviewCase.findMany({
      where: where.reviewCaseId ? { id: where.reviewCaseId } : {},
      select: { id: true, approvalState: true }
    })
    return cases.map((row) => ({
      ...row,
      subjects: reviewSubjectsFromState(row.approvalState, row.id)
    }))
  }
  const matches = (subject: ReviewCaseSubject, where: Where) =>
    Object.entries(where).every(
      ([key, value]) => subject[key as keyof Where] === value
    )
  async function modify(where: Where, data?: Patch) {
    let count = 0
    let first: ReviewCaseSubject | null = null
    for (const row of await rows(where)) {
      const subjects = row.subjects.flatMap((subject) => {
        if (!matches(subject, where)) return [subject]
        count++
        first = data ? { ...subject, ...data } : subject
        return data ? [first] : []
      })
      await db.reviewCase.update({
        where: { id: row.id },
        data: {
          approvalState: JSON.parse(
            JSON.stringify({ version: 1, subjects })
          ) as Prisma.InputJsonObject
        }
      })
    }
    return { count, first }
  }
  return {
    async create(input: {
      data: Parameters<typeof createReviewCaseSubject>[1]
    }) {
      const subject = await createReviewCaseSubject(db, input.data)
      if (!subject) throw new Error('Review evidence could not be created')
      return subject
    },
    async count(input: { where: Where }) {
      return (await rows(input.where))
        .flatMap((row) => row.subjects)
        .filter((subject) => matches(subject, input.where)).length
    },
    async updateMany(input: { where: Where; data: Patch }) {
      const { count } = await modify(input.where, input.data)
      return { count }
    },
    async update(input: { where: Where; data: Patch }) {
      const { first } = await modify(input.where, input.data)
      return first
    },
    async deleteMany(input: { where: Where }) {
      const { count } = await modify(input.where)
      return { count }
    },
    async findUnique(input: { where: Where }) {
      return (
        (await rows(input.where))
          .flatMap((row) => row.subjects)
          .find((subject) => matches(subject, input.where)) ?? null
      )
    }
  }
}
