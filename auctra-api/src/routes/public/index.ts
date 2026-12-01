import type { FastifyPluginAsync } from 'fastify'
import { enforcePublicDiscoveryRateLimit } from '../../lib/rateLimit'
import publicPropertyRoutes from './properties'
import newsletterRoutes from './newsletter'
import locationRoutes from './locations'
import homeRoutes from './home'

const publicRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('onRequest', async (request) => {
    await enforcePublicDiscoveryRateLimit(fastify, request)
  })
  await fastify.register(publicPropertyRoutes)
  await fastify.register(newsletterRoutes, { prefix: '/newsletter' })
  await fastify.register(locationRoutes)
  await fastify.register(homeRoutes)
}

export default publicRoutes
