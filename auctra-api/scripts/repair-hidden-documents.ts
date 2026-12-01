import { PrismaClient } from '@prisma/client'
import { repairHiddenDocumentFlags } from '../src/modules/operations/candidates/hiddenDocumentRepair'

const USAGE = `Usage: npm run repair:hidden-documents [-- --dry-run]

Hiding a document on one listing used to hide every upload of the same file on all
listings. This clears that flag on uploads whose own listing never hid the file
(the listing that did hide it keeps it hidden). Safe to re-run.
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
    const { restored } = await repairHiddenDocumentFlags(prisma, { dryRun })
    console.log(
      `${dryRun ? '[dry run] would make' : 'Made'} ${restored} uploads visible again.`
    )
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
