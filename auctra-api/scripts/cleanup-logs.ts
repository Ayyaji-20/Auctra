import { Client } from '@elastic/elasticsearch'
import { env } from '../src/config/env'
import { deleteLogsOlderThan, logIndexName } from '../src/infra/logIndex'

/** Usage: npm run logs:cleanup [-- <days>]; defaults to LOG_RETENTION_DAYS. */
async function main(): Promise<void> {
  const days = Number(process.argv[2] ?? env.LOG_RETENTION_DAYS)
  if (!Number.isInteger(days) || days < 0) {
    throw new Error(
      `days must be a non-negative integer, got ${process.argv[2]}`
    )
  }
  const client = new Client({ node: env.ELASTICSEARCH_URL })
  try {
    const deleted = await deleteLogsOlderThan(client, days)
    console.log(
      `Deleted ${deleted} log lines older than ${days} days from ${logIndexName()}`
    )
  } finally {
    await client.close()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
