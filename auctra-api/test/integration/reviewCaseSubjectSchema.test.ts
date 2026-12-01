import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { canonicalRequestHash } from '../../src/shared/canonicalHash'
import {
  createReviewCaseSubject,
  findReviewCaseSubjectsForCycle,
  updateEditableReviewCaseSubject
} from '../../src/dao/reviewCaseSubject.dao'
import { storedReviewSubjectSchema } from '../../src/schemas/reviewCaseApprovalState'

const prisma = new PrismaClient()
afterAll(async () => {
  await prisma.$disconnect()
})
function createCase() {
  return prisma.reviewCase.create({
    data: {
      reviewSubjectKey: 'state-test:' + randomUUID(),
      caseType: 'CREATE',
      catalogueActionIntent: 'CREATE'
    }
  })
}
function data(reviewCaseId: string, kind: 'PROPERTY' | 'AUCTION', cycle = 1) {
  const snapshotData = { data: { title: 'Original' }, documentChecksums: [] }
  return {
    reviewCaseId,
    cycle,
    kind,
    subjectKey: 'manual:' + randomUUID(),
    snapshotData,
    contentHash: canonicalRequestHash(snapshotData)
  }
}

describe('scoped evidence on the existing review case', () => {
  it('stores both scopes on the parent and keeps group approval steps separate', async () => {
    const row = await createCase()
    await createReviewCaseSubject(prisma, data(row.id, 'PROPERTY'))
    await createReviewCaseSubject(prisma, data(row.id, 'AUCTION'))
    const stored = await prisma.reviewCase.findUniqueOrThrow({
      where: { id: row.id },
      include: { approvalSteps: true }
    })
    expect(stored.approvalState).toMatchObject({ version: 1 })
    expect(stored.status).toBe('OPEN')
    expect(stored.approvalSteps).toEqual([])
    expect(
      await findReviewCaseSubjectsForCycle(prisma, row.id, 1)
    ).toHaveLength(2)
  })
  it('refuses duplicate scope/cycle and preserves other rounds', async () => {
    const row = await createCase()
    await createReviewCaseSubject(prisma, data(row.id, 'PROPERTY'))
    expect(
      await createReviewCaseSubject(prisma, data(row.id, 'PROPERTY'))
    ).toBeNull()
    await createReviewCaseSubject(prisma, data(row.id, 'PROPERTY', 2))
    expect(
      await findReviewCaseSubjectsForCycle(prisma, row.id, 1)
    ).toHaveLength(1)
    expect(
      await findReviewCaseSubjectsForCycle(prisma, row.id, 2)
    ).toHaveLength(1)
  })
  it('uses optimistic revisions without overwriting the other scope', async () => {
    const row = await createCase()
    const property = (await createReviewCaseSubject(
      prisma,
      data(row.id, 'PROPERTY')
    ))!
    const auction = await createReviewCaseSubject(
      prisma,
      data(row.id, 'AUCTION')
    )
    const snapshotData = { data: { title: 'Corrected' }, documentChecksums: [] }
    const patch = {
      snapshotData,
      contentHash: canonicalRequestHash(snapshotData)
    }
    expect(
      await updateEditableReviewCaseSubject(prisma, property, patch)
    ).toEqual({ count: 1 })
    expect(
      await updateEditableReviewCaseSubject(prisma, property, patch)
    ).toEqual({ count: 0 })
    expect(
      (await findReviewCaseSubjectsForCycle(prisma, row.id, 1)).find(
        (item) => item.kind === 'AUCTION'
      )
    ).toEqual(auction)
  })
  it('does not create evidence for a missing case', async () => {
    expect(
      await createReviewCaseSubject(prisma, data(randomUUID(), 'PROPERTY'))
    ).toBeNull()
  })
  it.each([
    { cycle: 0 },
    { revision: 0 },
    { subjectKey: '' },
    { subjectKey: ' padded ' },
    { contentHash: 'invalid' },
    { snapshotData: [] }
  ])('rejects malformed stored evidence: %j', async (invalid) => {
    const row = await createCase()
    const subject = (await createReviewCaseSubject(
      prisma,
      data(row.id, 'PROPERTY')
    ))!
    expect(
      storedReviewSubjectSchema.safeParse({ ...subject, ...invalid }).success
    ).toBe(false)
  })
})
