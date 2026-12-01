import { Client } from '@elastic/elasticsearch'
import { PrismaClient } from '@prisma/client'
import { env } from '../src/config/env'
import { ensureReviewCaseIndex } from '../src/modules/operations/reviewCases/search/reviewCaseSearchIndex'
import { reindexAllReviewCases } from '../src/modules/operations/reviewCases/search/indexReviewCases.service'
import {
  ensureCatalogueWorkflowIndex,
  reindexCatalogueWorkflow,
  workflowIndexName
} from '../src/modules/operations/catalogue/catalogueWorkflowIndex'

/** Retired 2026-10-29 (lists moved to the workflow index); deleted here if it still exists. */
const RETIRED_CATALOGUE_INDEX = 'operations_catalogue'
/** Retired 2026-11-17 (public search moved to Postgres); deleted here if it still exists. */
const RETIRED_PROPERTIES_INDEX = 'auctra-properties'

async function resetElasticsearch(): Promise<void> {
  const client = new Client({ node: env.ELASTICSEARCH_URL })
  const reviewIndex = env.ELASTICSEARCH_REVIEW_CASES_INDEX
  const workflowIndex = workflowIndexName()

  console.log('--- Resetting Elasticsearch indexes ---')

  try {
    // Delete all indexes
    for (const index of [
      RETIRED_PROPERTIES_INDEX,
      reviewIndex,
      RETIRED_CATALOGUE_INDEX,
      workflowIndex
    ]) {
      try {
        const aliasExists = await client.indices.existsAlias({ name: index })
        if (aliasExists) {
          const mapping = await client.indices.getAlias({ name: index })
          for (const realIndex of Object.keys(mapping)) {
            await client.indices.delete({ index: realIndex })
            console.log(`Deleted concrete index behind alias: ${realIndex}`)
          }
        } else {
          const exists = await client.indices.exists({ index })
          if (exists) {
            await client.indices.delete({ index })
            console.log(`Deleted existing index: ${index}`)
          } else {
            console.log(`Index ${index} did not exist, creating fresh`)
          }
        }
      } catch (e: any) {
        console.warn(`Soft warning during deletion of [${index}]: ${e.message}`)
      }
    }

    // Recreate all indexes with their mappings
    await ensureReviewCaseIndex(client)
    await ensureCatalogueWorkflowIndex(client)
    console.log(`Created fresh indexes: ${reviewIndex}, ${workflowIndex}`)

    const prisma = new PrismaClient()
    try {
      await prisma.$connect()

      // Sync review cases index
      const reviewResult = await reindexAllReviewCases(prisma, client, {
        targetIndex: reviewIndex
      })
      console.log(
        `Re-indexed ${reviewResult.indexed} review cases (scanned ${reviewResult.scanned})`
      )

      const workflowResult = await reindexCatalogueWorkflow(
        prisma,
        client,
        console.log
      )
      console.log(`Re-indexed ${workflowResult.rows} catalogue workflow rows`)
    } finally {
      await prisma.$disconnect()
    }

    console.log('--- Elasticsearch reset completed successfully ---')
  } catch (error) {
    console.error('Failed to reset Elasticsearch index:', error)
    process.exitCode = 1
  } finally {
    await client.close()
  }
}

void resetElasticsearch()
