import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { Client } from '@elastic/elasticsearch'
import type { FastifyInstance } from 'fastify'
import { env } from '../src/config/env'
import { AppError } from '../src/http/errors'
import { formatReviewReference } from '../src/lib/reviewReference'
import { SUPER_ADMIN_EMAIL } from '../src/modules/access/superAdmin'
import { findReviewCaseApprovalStepsForCycle } from '../src/dao/reviewCaseApprovalStep.dao'
import { reviewSubjectsFromState } from '../src/schemas/reviewCaseApprovalState'
import { approvalCycleIsInProgress } from '../src/modules/operations/reviewCases/reviewCaseEditGuard'
import { loadReviewCaseWithClient } from '../src/modules/operations/reviewCases/reviewCaseQuery.service'
import { requestReviewCaseChangesTransaction } from '../src/modules/operations/reviewCases/approval/approvalSteps.service'
import { submitReviewCasePair } from '../src/modules/operations/reviewCases/approval/reviewCasePairSubmit.service'
import { syncReviewCaseSearchIndex } from '../src/modules/operations/reviewCases/search/reviewCaseSearchSync'

const REASON =
  'Returned from the old approval round so property and auction can be reviewed together.'
const APPLY_WITHOUT_CONFIRM_LIMIT = 40

const ACTOR_EMAILS = [SUPER_ADMIN_EMAIL, 'admin@auctra.in']

const USAGE = `Usage: npm run legacy:resubmit [-- --actor email] [-- --apply] [-- --confirm]

Lists open reviews still in the old approval round: submitted, not awaiting
publish, and the current cycle has no property subject and no auction subject.
That is the yellow "return to data entry" banner. Draft reviews that were never
submitted are left alone. The catalogue badges are published listings and can
differ from this list.

The audit actor is the first active account among superadmin@auctra.in and
admin@auctra.in. Pass --actor to choose a different email. The script does
not sign in, so it does not take a password.

Default is a dry run. --apply returns each listed round to the steward and
submits it again, which starts the paired property and auction review. Stored
property and auction details are kept. A round that cannot be resubmitted stays
with the steward and is printed as a failure.

--apply stops without writing when the list is longer than ${APPLY_WITHOUT_CONFIRM_LIMIT}.
Pass --confirm with --apply only after you have read that list.

Wait until npm run index:review-cases has exited. Both jobs read the same tables.
`

type LegacyRound = {
  id: string
  reference: string
  cycle: number
}

function messageOf(error: unknown) {
  if (error instanceof AppError) return `${error.code}: ${error.message}`
  if (error instanceof Error) return error.message
  return 'Unknown error'
}

function appStub(prisma: PrismaClient, elasticsearch: Client): FastifyInstance {
  return {
    prisma,
    elasticsearch,
    log: {
      warn(payload: unknown, message?: string) {
        console.warn(message ?? 'search sync warning', payload)
      }
    }
  } as FastifyInstance
}

function classify(
  approvalState: unknown,
  reviewCaseId: string,
  cycle: number
): 'legacy' | 'paired' | 'partial' {
  const current = reviewSubjectsFromState(approvalState, reviewCaseId).filter(
    (subject) => subject.cycle === cycle
  )
  const property = current.some((subject) => subject.kind === 'PROPERTY')
  const auction = current.some((subject) => subject.kind === 'AUCTION')
  if (property && auction) return 'paired'
  if (property || auction) return 'partial'
  return 'legacy'
}

async function findLegacyRounds(prisma: PrismaClient) {
  const rows = await prisma.reviewCase.findMany({
    where: {
      status: 'OPEN',
      submittedForApprovalAt: { not: null },
      awaitingPublishAt: null
    },
    select: {
      id: true,
      referenceNumber: true,
      approvalCycle: true,
      approvalState: true
    },
    orderBy: { referenceNumber: 'asc' }
  })
  const rounds: LegacyRound[] = []
  const partial: LegacyRound[] = []
  const unreadable: string[] = []
  for (const row of rows) {
    const reference = formatReviewReference(row.referenceNumber)
    try {
      const kind = classify(row.approvalState, row.id, row.approvalCycle)
      const item = { id: row.id, reference, cycle: row.approvalCycle }
      if (kind === 'legacy') rounds.push(item)
      else if (kind === 'partial') partial.push(item)
    } catch (error) {
      unreadable.push(`${reference}: ${messageOf(error)}`)
    }
  }
  return { rounds, partial, unreadable }
}

function emptySubject() {
  return { id: null, revision: null, contentHash: null }
}

async function resubmitOne(
  prisma: PrismaClient,
  fastify: FastifyInstance,
  id: string,
  actorUserId: string
) {
  const reviewCase = await loadReviewCaseWithClient(prisma, id)
  if (!approvalCycleIsInProgress(reviewCase))
    return 'skipped: approval already ended'
  const step = (
    await findReviewCaseApprovalStepsForCycle(
      prisma,
      id,
      reviewCase.approvalCycle
    )
  ).find((item) => item.status === 'PENDING')
  if (!step) return 'skipped: no pending approval step'
  await prisma.$transaction((tx) =>
    requestReviewCaseChangesTransaction(tx, {
      reviewCase,
      step,
      version: reviewCase.version,
      actorUserId,
      requestId: randomUUID(),
      reasonNote: REASON
    })
  )
  try {
    const fresh = await loadReviewCaseWithClient(prisma, id)
    const queued = fresh.candidates.filter(
      (candidate) => candidate.queueDisposition === 'QUEUE'
    )
    await submitReviewCasePair(fastify, {
      reviewCaseId: id,
      requestId: randomUUID(),
      version: fresh.version,
      cycle: fresh.approvalCycle,
      candidateVersions: queued.map((candidate) => ({
        candidateId: candidate.id,
        version: candidate.version
      })),
      subjects: { property: emptySubject(), auction: emptySubject() },
      reasonNote: REASON,
      actor: {
        userId: actorUserId,
        canReview: true,
        canApprove: true,
        isSuperAdmin: true
      }
    })
  } catch (error) {
    await syncReviewCaseSearchIndex(fastify, id).catch((syncError: unknown) => {
      console.warn(`search sync failed: ${messageOf(syncError)}`)
    })
    throw new Error(
      `sent back to the steward; paired submit did not finish: ${messageOf(error)}`
    )
  }
  return 'submitted for paired review'
}

function actorEmail(args: string[]) {
  const index = args.indexOf('--actor')
  const email = index >= 0 ? args[index + 1]?.trim() : undefined
  if (index >= 0 && !email) throw new Error('Pass an email after --actor')
  return email ? [email] : ACTOR_EMAILS
}

async function findActor(prisma: PrismaClient, emails: string[]) {
  for (const email of emails) {
    const actor = await prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, status: true }
    })
    if (actor?.status === 'ACTIVE') return actor
  }
  throw new Error(`No active account found for ${emails.join(' or ')}`)
}

function printList(title: string, rows: LegacyRound[]) {
  console.log(`${title}: ${rows.length}`)
  for (const row of rows) console.log(`  ${row.reference}  cycle ${row.cycle}`)
}

async function run() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE)
    return
  }
  const apply = args.includes('--apply')
  const confirm = args.includes('--confirm')
  const prisma = new PrismaClient()
  const elasticsearch = new Client({ node: env.ELASTICSEARCH_URL })
  const fastify = appStub(prisma, elasticsearch)
  try {
    await prisma.$connect()
    const actor = await findActor(prisma, actorEmail(args))
    console.log(`Acting as ${actor.email}`)
    const found = await findLegacyRounds(prisma)
    printList('Old approval rounds', found.rounds)
    printList('Partial rounds left untouched', found.partial)
    if (found.unreadable.length) {
      console.log(`Unreadable approval state: ${found.unreadable.length}`)
      for (const line of found.unreadable) console.log(`  ${line}`)
    }
    if (!apply) {
      console.log('Dry run: no changes. Re-run with --apply to resubmit.')
      return
    }
    if (found.rounds.length > APPLY_WITHOUT_CONFIRM_LIMIT && !confirm) {
      console.log(
        `Refusing to apply ${found.rounds.length} rounds. Re-run with --apply --confirm after reading the list.`
      )
      process.exitCode = 1
      return
    }
    let submitted = 0
    let skipped = 0
    let failed = 0
    for (const round of found.rounds) {
      try {
        const result = await resubmitOne(prisma, fastify, round.id, actor.id)
        if (result.startsWith('skipped')) skipped += 1
        else submitted += 1
        console.log(`${round.reference}: ${result}`)
      } catch (error) {
        failed += 1
        console.error(`${round.reference}: ${messageOf(error)}`)
      }
    }
    console.log(`Submitted: ${submitted}`)
    console.log(`Skipped: ${skipped}`)
    console.log(`Failed: ${failed}`)
    if (failed > 0) process.exitCode = 1
  } finally {
    await prisma.$disconnect()
    await elasticsearch.close()
  }
}

run().catch((error) => {
  console.error(messageOf(error))
  process.exitCode = 1
})
