import { PrismaClient } from '@prisma/client'
import { Client } from '@elastic/elasticsearch'
import { env } from '../src/config/env'
import { reindexAllReviewCases } from '../src/modules/operations/reviewCases/search/indexReviewCases.service'
import { reviewCaseSearchMappings } from '../src/modules/operations/reviewCases/search/reviewCaseSearchIndex'

const USAGE = `Usage: npm run migrate:review-cases [-- --dry-run]

Safely migrates the review cases Elasticsearch index with zero downtime using the Alias Pattern.
It creates a new timestamped index (e.g., operations_review_1699999999), backfills all data
from Postgres, and atomically swaps the alias to the new index.
`

async function runMigration(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE)
    return
  }

  const dryRun = args.includes('--dry-run')
  const aliasName = env.ELASTICSEARCH_REVIEW_CASES_INDEX
  const timestamp = Date.now()
  const targetIndex = `${aliasName}_${timestamp}`

  const startTime = Date.now()
  console.log('--- Starting zero-downtime review-case search migration ---')
  console.log(`Alias: ${aliasName}`)
  console.log(`Target Index: ${targetIndex}`)

  const prisma = new PrismaClient()
  const client = new Client({ node: env.ELASTICSEARCH_URL })

  try {
    if (dryRun) {
      console.log('Dry run mode. Would create index and alias.')
      return
    }

    // 1. Create the new concrete index
    console.log(`Creating new index ${targetIndex}...`)
    await client.indices.create({
      index: targetIndex,
      settings: { number_of_replicas: 0 },
      mappings: reviewCaseSearchMappings
    })

    // 2. Reindex data into the new concrete index
    console.log(`Reindexing all data into ${targetIndex}...`)
    await prisma.$connect()
    const result = await reindexAllReviewCases(prisma, client, {
      dryRun: false,
      targetIndex
    })

    console.log(`Review cases scanned: ${result.scanned}`)
    console.log(`Indexed: ${result.indexed}`)
    console.log(`Failed: ${result.failed}`)

    if (result.failed > 0) {
      throw new Error(
        `Indexing failed for ${result.failed} documents. Aborting alias swap.`
      )
    }

    // 3. Atomically swap the alias
    console.log(`Swapping alias ${aliasName} to point to ${targetIndex}...`)

    // Find what the alias currently points to
    const aliasExists = await client.indices.existsAlias({ name: aliasName })
    let actions: any[] = []

    if (aliasExists) {
      // Get current concrete index(es) for the alias
      const currentIndices = await client.indices.getAlias({ name: aliasName })
      const indicesToRemove = Object.keys(currentIndices)

      for (const oldIndex of indicesToRemove) {
        actions.push({ remove: { index: oldIndex, alias: aliasName } })
      }
    } else {
      // Verify the aliasName itself isn't a legacy concrete index without an alias
      const legacyConcreteExists = await client.indices.exists({
        index: aliasName
      })
      if (legacyConcreteExists) {
        console.warn(`WARNING: ${aliasName} is a concrete index, not an alias!`)
        console.warn(
          `We cannot swap the alias. You must manually delete the index '${aliasName}' and re-run.`
        )
        throw new Error(
          'Cannot swap alias over a legacy concrete index of the same name.'
        )
      }
    }

    actions.push({ add: { index: targetIndex, alias: aliasName } })

    await client.indices.updateAliases({
      body: { actions }
    })

    console.log('--- Migration complete successfully ---')
  } catch (error) {
    console.error('A critical error occurred during migration:', error)
    process.exitCode = 1
  } finally {
    const duration = (Date.now() - startTime) / 1000
    console.log(`Total migration time: ${duration.toFixed(2)}s`)
    await prisma.$disconnect()
    await client.close()
  }
}

void runMigration()
