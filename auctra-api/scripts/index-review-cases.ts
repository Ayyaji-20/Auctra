import { PrismaClient } from '@prisma/client'
import { Client } from '@elastic/elasticsearch'
import { env } from '../src/config/env'
import { ensureReviewCaseIndex } from '../src/modules/operations/reviewCases/search/reviewCaseSearchIndex'
import { reindexAllReviewCases } from '../src/modules/operations/reviewCases/search/indexReviewCases.service'

const USAGE = `Usage: npm run index:review-cases [-- --dry-run] [-- --limit N]

Rebuilds the operations_review Elasticsearch index from every review case in Postgres
(OPEN, APPROVED, REJECTED, SUPERSEDED). Deletes Elasticsearch documents whose ids
are not in Postgres. Run after mapping changes, ES incidents, or bulk catalogue work.
--limit caps how many cases are rebuilt (keyset order by id). Leftover deletes still
compare against every Postgres id.
`

async function runIndexing(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE)
    return
  }

  const dryRun = args.includes('--dry-run')
  const limitIndex = args.indexOf('--limit')
  const limit =
    limitIndex >= 0
      ? Number.parseInt(args[limitIndex + 1] ?? '', 10)
      : undefined

  const targetIndex = env.ELASTICSEARCH_REVIEW_CASES_INDEX

  const startTime = Date.now()
  console.log('--- Starting review-case search indexing ---')
  console.log(`Index: ${targetIndex}`)

  const prisma = new PrismaClient()
  const client = new Client({ node: env.ELASTICSEARCH_URL })

  try {
    await prisma.$connect()
    await ensureReviewCaseIndex(client)
    const result = await reindexAllReviewCases(prisma, client, {
      dryRun,
      limit: Number.isFinite(limit) ? limit : undefined,
      targetIndex
    })
    console.log(`Review cases scanned: ${result.scanned}`)
    if (result.dryRun) {
      console.log('Dry run: no Elasticsearch writes')
      return
    }
    console.log('--- Review-case search indexing complete ---')
    console.log(`Indexed: ${result.indexed}`)
    console.log(`Failed: ${result.failed}`)
    console.log(`Batches: ${result.batches}`)
    if (result.deleted !== undefined) {
      console.log(`Deleted leftovers: ${result.deleted}`)
      if (result.deleteFailed) {
        console.log(`Failed deletes: ${result.deleteFailed}`)
      }
    }
    if (result.failed > 0 || (result.deleteFailed ?? 0) > 0) {
      process.exitCode = 1
    }
  } catch (error) {
    console.error(
      'A critical error occurred during review-case indexing:',
      error
    )
    process.exitCode = 1
  } finally {
    const duration = (Date.now() - startTime) / 1000
    console.log(`Total indexing time: ${duration.toFixed(2)}s`)
    await prisma.$disconnect()
    await client.close()
  }
}

void runIndexing()
