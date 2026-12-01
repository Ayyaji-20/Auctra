import fp from 'fastify-plugin'
import type { Client } from '@elastic/elasticsearch'
import type { PrismaClient } from '@prisma/client'
import { ensureCatalogueWorkflowIndex } from '../modules/operations/catalogue/catalogueWorkflowIndex'
import { ensureReviewCaseIndex } from '../modules/operations/reviewCases/search/reviewCaseSearchIndex'
import { closeInfra, type Infra } from './index'

declare module 'fastify' {
  interface FastifyInstance {
    infra: Infra
    prisma: PrismaClient
    prismaReplica: PrismaClient
    elasticsearch: Client
  }
}

/**
 * Exposes the process's infrastructure to routes. `owned` infra is closed with the app;
 * infra passed in by a caller (tests) is closed by that caller.
 */
export default fp<{ infra: Infra; owned: boolean }>(
  async (fastify, { infra, owned }) => {
    await ensureReviewCaseIndex(infra.search)
    await ensureCatalogueWorkflowIndex(infra.search)

    fastify.decorate('infra', infra)
    fastify.decorate('prisma', infra.db)
    fastify.decorate('prismaReplica', infra.replica)
    fastify.decorate('elasticsearch', infra.search)

    if (owned) {
      fastify.addHook('onClose', () => closeInfra(infra))
    }
  },
  { name: 'infra' }
)
