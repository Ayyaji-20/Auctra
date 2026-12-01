import Fastify, { LogController } from 'fastify'
import type { Logger } from 'pino'
import errorHandlerPlugin from './http/errorHandler'
import infraPlugin from './infra/plugin'
import { createInfra, type Infra } from './infra'
import { isDatabaseUp } from './infra/db'
import authPlugin from './http/guards'
import authRoutes from './routes/auth'
import userRoutes from './routes/users'
import groupRoutes from './routes/groups'
import permissionRoutes from './routes/permissions'
import sourceRoutes from './routes/sources'
import scraperRoutes from './routes/scrapers'
import ingestionRoutes from './routes/ingestion'
import operationsRoutes from './routes/operations'
import publicRoutes from './routes/public'
import pageRoutes from './routes/pages'
import { env } from './config/env'
import { generateRequestId } from './http/requestId'
import { bootstrapSuperAdminOnStartup } from './modules/access/superAdmin'
import meRoutes from './routes/me'

export type BuildAppOptions = {
  logger: Logger
  infra?: Infra
}

export async function buildApp({ logger, infra }: BuildAppOptions) {
  const app = Fastify({
    loggerInstance: logger,
    trustProxy: env.TRUST_PROXY,
    requestIdHeader: false,
    genReqId: generateRequestId,
    logController: new LogController({ requestIdLogLabel: 'requestId' })
  })

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id)
  })

  await app.register(errorHandlerPlugin)
  await app.register(infraPlugin, {
    infra: infra ?? (await createInfra(logger)),
    owned: !infra
  })
  await app.register(authPlugin)
  await bootstrapSuperAdminOnStartup(app.prisma, env.NODE_ENV)

  app.get('/healthz', async () => {
    const [postgresUp, elasticsearchOk] = await Promise.all([
      isDatabaseUp(app.prisma),
      app.elasticsearch.ping().catch(() => false)
    ])
    const postgres: 'up' | 'down' = postgresUp ? 'up' : 'down'
    const elasticsearch: 'up' | 'down' = elasticsearchOk ? 'up' : 'down'
    return {
      status: postgres === 'up' && elasticsearch === 'up' ? 'ok' : 'degraded',
      backend: 'up',
      postgres,
      elasticsearch
    }
  })

  await app.register(authRoutes, { prefix: '/api/v1/auth' })
  await app.register(userRoutes, { prefix: '/api/v1/users' })
  await app.register(groupRoutes, { prefix: '/api/v1/groups' })
  await app.register(permissionRoutes, { prefix: '/api/v1/permissions' })
  await app.register(sourceRoutes, { prefix: '/api/v1/sources' })
  await app.register(scraperRoutes, { prefix: '/api/v1/scrapers' })
  await app.register(ingestionRoutes, { prefix: '/api/v1/ingestion' })
  await app.register(operationsRoutes, { prefix: '/api/v1/operations' })
  await app.register(publicRoutes, { prefix: '/api/v1/public' })
  await app.register(meRoutes, { prefix: '/api/v1/me' })

  // Page routes — no prefix, served at root (/, /properties, /properties/:id)
  await app.register(pageRoutes)

  return app
}
