import { PrismaClient } from '@prisma/client'
import { backfillApprovalSignoffs } from '../src/modules/operations/reviewCases/approval/signoffBackfill'

const USAGE = `Usage: npm run backfill:signoffs [-- --dry-run]

Copies approval proof from audit_events into approval_signoffs,
retained_approvals and review_cases (approval_record, paired_cycle). Run once
after the 20261029100000 and 20261029110000 migrations, before deploying the new API.
Safe to re-run: existing rows are skipped.
`

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE)
    return
  }
  const dryRun = args.includes('--dry-run')
  const prisma = new PrismaClient()
  try {
    const counts = await backfillApprovalSignoffs(prisma, { dryRun })
    console.log(
      dryRun
        ? `[dry run] ${counts.signoffs} sign-offs and ${counts.retained} retained approvals found in the audit log (rows already copied are skipped on a real run); would fill ${counts.approvalRecords} approval records and ${counts.pairedCycles} paired cycles; ${counts.skipped} unusable audit rows.`
        : `Inserted ${counts.signoffs} sign-offs and ${counts.retained} retained approvals; filled ${counts.approvalRecords} approval records and ${counts.pairedCycles} paired cycles; skipped ${counts.skipped} unusable audit rows.`
    )
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
