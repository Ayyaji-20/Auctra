import type { Client } from '@elastic/elasticsearch'
import { env } from '../config/env'
import { createIndexIfMissing } from './search'

/**
 * Only these fields are indexed; anything else stays readable in `_source`. Fixed
 * mappings mean a field logged as text in one line and an object in another can't
 * get lines rejected, and arbitrary keys can't grow the mapping without bound.
 */
export const logsMappings = {
  dynamic: false,
  properties: {
    '@timestamp': { type: 'date' },
    level: { type: 'integer' },
    message: { type: 'text' },
    service: { type: 'keyword' },
    environment: { type: 'keyword' },
    hostname: { type: 'keyword' },
    reqId: { type: 'keyword' },
    responseTime: { type: 'float' },
    req: {
      properties: {
        method: { type: 'keyword' },
        url: { type: 'keyword' },
        remoteAddress: { type: 'keyword' }
      }
    },
    res: { properties: { statusCode: { type: 'short' } } },
    err: {
      properties: {
        type: { type: 'keyword' },
        code: { type: 'keyword' },
        message: { type: 'text' },
        stack: { type: 'text', index: false }
      }
    }
  }
} as const

export function logIndexName(): string {
  return env.ELASTICSEARCH_LOGS_INDEX
}

export async function ensureLogIndex(client: Client): Promise<void> {
  await createIndexIfMissing(client, {
    index: logIndexName(),
    settings: { number_of_shards: 1, number_of_replicas: 0 },
    mappings: logsMappings
  })
}

/** Deletes log lines older than `days`, then frees their disk space. */
export async function deleteLogsOlderThan(
  client: Client,
  days: number
): Promise<number> {
  const result = await client.deleteByQuery({
    index: logIndexName(),
    query: { range: { '@timestamp': { lt: `now-${days}d` } } },
    conflicts: 'proceed',
    slices: 'auto',
    refresh: true
  })
  const deleted = result.deleted ?? 0
  if (deleted > 0) {
    await client.indices.forcemerge({
      index: logIndexName(),
      only_expunge_deletes: true
    })
  }
  return deleted
}
