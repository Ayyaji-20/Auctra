import { PrismaClient } from '@prisma/client'
import { Client } from '@elastic/elasticsearch'
import { env } from '../src/config/env'
import {
  ensureCatalogueWorkflowIndex,
  reindexCatalogueWorkflow
} from '../src/modules/operations/catalogue/catalogueWorkflowIndex'

async function runIndexing(): Promise<void> {
  const prisma = new PrismaClient()
  const client = new Client({ node: env.ELASTICSEARCH_URL })
  try {
    await prisma.$connect()
    await ensureCatalogueWorkflowIndex(client)
    console.log('--- Indexing catalogue workflow ---')
    const result = await reindexCatalogueWorkflow(prisma, client, (line) =>
      console.log(`[${new Date().toISOString()}] ${line}`)
    )
    console.log(
      `--- Catalogue workflow done: ${result.groups} groups, ${result.rows} rows, ` +
        `${result.failed} failed, ${result.removed} removed ---`
    )
    if (result.failed > 0) process.exitCode = 1
  } finally {
    await prisma.$disconnect()
    await client.close()
  }
}

runIndexing().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
