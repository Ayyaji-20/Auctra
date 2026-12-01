import { Prisma, type PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { reviewedSubjectSchema } from '../../../../schemas/reviewCasePairApproval'
import { isPlainObject } from '../../../../shared/objects'
import { retainedReviewersSchema } from './retainedSubjectEvidence'

const BATCH = 500

const stepEvidenceSchema = z.object({
  cycle: z.number().int().positive(),
  stepVersion: z.number().int().positive(),
  subjects: z.object({
    property: reviewedSubjectSchema,
    auction: reviewedSubjectSchema
  }),
  approvedSubjectKinds: z.unknown().optional()
})

const retainedEvidenceSchema = z.object({
  cycle: z.number().int().positive(),
  kind: z.enum(['PROPERTY', 'AUCTION']),
  subject: reviewedSubjectSchema,
  sourceCaseId: z.string().uuid(),
  sourceCycle: z.number().int().positive(),
  sourceSubject: reviewedSubjectSchema,
  reviewers: retainedReviewersSchema
})

/**
 * Which subjects a step approved. Events written before the field existed approved
 * both; a malformed list approves neither (it was never accepted as proof).
 */
function approvedKinds(value: unknown) {
  if (value === undefined) return { property: true, auction: true }
  const valid =
    Array.isArray(value) &&
    new Set(value).size === value.length &&
    value.every((kind) => kind === 'PROPERTY' || kind === 'AUCTION')
  return {
    property: valid && value.includes('PROPERTY'),
    auction: valid && value.includes('AUCTION')
  }
}

async function forEachAuditPage(
  prisma: PrismaClient,
  where: Prisma.AuditEventWhereInput,
  handle: (
    rows: Array<{
      id: string
      targetId: string
      actorUserId: string | null
      action: string
      afterData: Prisma.JsonValue
      createdAt: Date
    }>
  ) => Promise<void>
) {
  let cursor: string | undefined
  for (;;) {
    const rows = await prisma.auditEvent.findMany({
      where,
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        targetId: true,
        actorUserId: true,
        action: true,
        afterData: true,
        createdAt: true
      }
    })
    if (rows.length === 0) return
    await handle(rows)
    cursor = rows[rows.length - 1]!.id
    if (rows.length < BATCH) return
  }
}

/**
 * Copies step sign-offs, retained approvals, approval records and paired cycles
 * out of the audit log, oldest first.
 * Safe to re-run. A dry run counts usable audit rows, including ones already copied.
 */
export async function backfillApprovalSignoffs(
  prisma: PrismaClient,
  options: { dryRun?: boolean } = {}
) {
  const counts = {
    signoffs: 0,
    retained: 0,
    approvalRecords: 0,
    pairedCycles: 0,
    skipped: 0
  }

  await forEachAuditPage(
    prisma,
    {
      targetType: 'review_case_approval_step',
      action: {
        in: [
          'REVIEW_CASE_PAIR_STEP_APPROVED',
          'REVIEW_CASE_PAIR_STEP_CARRIED_FORWARD'
        ]
      }
    },
    async (rows) => {
      const steps = await prisma.reviewCaseApprovalStep.findMany({
        where: { id: { in: rows.map((row) => row.targetId) } },
        select: { id: true, reviewCaseId: true }
      })
      const data: Prisma.ApprovalSignoffCreateManyInput[] = []
      for (const row of rows) {
        const step = steps.find((item) => item.id === row.targetId)
        const parsed = stepEvidenceSchema.safeParse(row.afterData)
        if (!step || !parsed.success) {
          counts.skipped += 1
          continue
        }
        const { property, auction } = parsed.data.subjects
        const direct = row.action === 'REVIEW_CASE_PAIR_STEP_APPROVED'
        const kinds = approvedKinds(parsed.data.approvedSubjectKinds)
        data.push({
          reviewCaseId: step.reviewCaseId,
          stepId: step.id,
          cycle: parsed.data.cycle,
          stepVersion: parsed.data.stepVersion,
          kind: direct ? 'APPROVED' : 'CARRIED_FORWARD',
          approvesProperty: direct && kinds.property,
          approvesAuction: direct && kinds.auction,
          propertySubjectId: property.id,
          propertyRevision: property.revision,
          propertyContentHash: property.contentHash,
          auctionSubjectId: auction.id,
          auctionRevision: auction.revision,
          auctionContentHash: auction.contentHash,
          actorUserId: row.actorUserId,
          createdAt: row.createdAt
        })
      }
      if (!options.dryRun && data.length)
        counts.signoffs += (
          await prisma.approvalSignoff.createMany({
            data,
            skipDuplicates: true
          })
        ).count
      else counts.signoffs += data.length
    }
  )

  await forEachAuditPage(
    prisma,
    {
      targetType: 'review_case',
      action: 'REVIEW_CASE_SUBJECT_APPROVAL_RETAINED'
    },
    async (rows) => {
      const caseIds = new Set(
        (
          await prisma.reviewCase.findMany({
            where: { id: { in: rows.map((row) => row.targetId) } },
            select: { id: true }
          })
        ).map((item) => item.id)
      )
      const data: Prisma.RetainedApprovalCreateManyInput[] = []
      for (const row of rows) {
        const parsed = retainedEvidenceSchema.safeParse(row.afterData)
        if (
          !caseIds.has(row.targetId) ||
          !parsed.success ||
          parsed.data.subject.contentHash !==
            parsed.data.sourceSubject.contentHash
        ) {
          counts.skipped += 1
          continue
        }
        const value = parsed.data
        data.push({
          reviewCaseId: row.targetId,
          cycle: value.cycle,
          subjectKind: value.kind,
          subjectId: value.subject.id,
          subjectRevision: value.subject.revision,
          contentHash: value.subject.contentHash,
          sourceReviewCaseId: value.sourceCaseId,
          sourceCycle: value.sourceCycle,
          sourceSubjectId: value.sourceSubject.id,
          sourceSubjectRevision: value.sourceSubject.revision,
          reviewers: value.reviewers,
          createdAt: row.createdAt
        })
      }
      if (!options.dryRun && data.length)
        counts.retained += (
          await prisma.retainedApproval.createMany({
            data,
            skipDuplicates: true
          })
        ).count
      else counts.retained += data.length
    }
  )

  counts.approvalRecords = await backfillApprovalRecords(prisma, options)
  counts.pairedCycles = await backfillPairedCycles(prisma, options)
  return counts
}

/** Latest approval record of each approved case that does not have one yet. */
async function backfillApprovalRecords(
  prisma: PrismaClient,
  options: { dryRun?: boolean }
) {
  let filled = 0
  let cursor: string | undefined
  for (;;) {
    const cases = await prisma.reviewCase.findMany({
      where: { status: 'APPROVED', approvalRecord: { equals: Prisma.DbNull } },
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { id: 'asc' },
      select: { id: true }
    })
    if (cases.length === 0) return filled
    for (const { id } of cases) {
      const audit = await prisma.auditEvent.findFirst({
        where: {
          targetType: 'review_case',
          targetId: id,
          action: 'REVIEW_CASE_APPROVED'
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { afterData: true }
      })
      if (!isPlainObject(audit?.afterData)) continue
      const { version: _version, ...approvalRecord } = audit.afterData
      if (!options.dryRun)
        await prisma.reviewCase.update({
          where: { id },
          data: { approvalRecord: approvalRecord as Prisma.InputJsonObject }
        })
      filled += 1
    }
    cursor = cases[cases.length - 1]!.id
    if (cases.length < BATCH) return filled
  }
}

/** Highest cycle each case submitted through the paired workflow. */
async function backfillPairedCycles(
  prisma: PrismaClient,
  options: { dryRun?: boolean }
) {
  let filled = 0
  await forEachAuditPage(
    prisma,
    {
      targetType: 'review_case',
      action: 'REVIEW_CASE_SUBMITTED_FOR_APPROVAL',
      afterData: { path: ['workflow'], equals: 'PAIRED' }
    },
    async (rows) => {
      const latest = new Map<string, number>()
      for (const row of rows) {
        const cycle = isPlainObject(row.afterData) ? row.afterData.cycle : null
        if (typeof cycle !== 'number') continue
        latest.set(row.targetId, Math.max(cycle, latest.get(row.targetId) ?? 0))
      }
      for (const [id, cycle] of latest) {
        // Only raise the stored cycle, so re-runs and page order cannot lower it.
        const where = {
          id,
          OR: [{ pairedCycle: null }, { pairedCycle: { lt: cycle } }]
        }
        filled += options.dryRun
          ? await prisma.reviewCase.count({ where })
          : (
              await prisma.reviewCase.updateMany({
                where,
                data: { pairedCycle: cycle }
              })
            ).count
      }
    }
  )
  return filled
}
