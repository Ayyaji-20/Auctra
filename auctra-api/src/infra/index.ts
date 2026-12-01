import type { PrismaClient } from '@prisma/client'
import { Client } from '@elastic/elasticsearch'
import type { Logger } from 'pino'
import { env } from '../config/env'
import { connectDatabases, disconnectDatabases } from './db'
import { createEmailProvider, type EmailProvider } from './email'
import { createQueueClient, type QueueClient } from './queue'
import { closeS3Clients } from './s3'
import { closeSnsClient } from './sns'

export type Infra = {
  db: PrismaClient
  replica: PrismaClient // for now read replica is same as primary but we can change it in future
  search: Client
  queue: QueueClient
  email: EmailProvider
  log: Logger
}

export async function createInfra(log: Logger): Promise<Infra> {
  const { primary, replica } = await connectDatabases()
  return {
    db: primary,
    replica,
    search: new Client({ node: env.ELASTICSEARCH_URL }),
    queue: createQueueClient(),
    email: createEmailProvider(log),
    log
  }
}

export async function closeInfra(infra: Infra): Promise<void> {
  infra.queue.close()
  infra.email.close()
  closeS3Clients()
  closeSnsClient()
  await Promise.allSettled([
    infra.search.close(),
    disconnectDatabases({ primary: infra.db, replica: infra.replica })
  ])
}
