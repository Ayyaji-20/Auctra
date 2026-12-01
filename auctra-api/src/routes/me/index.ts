import type { FastifyPluginAsync } from 'fastify'
import watchlistRoutes from './watchlist'
import propertyActionRoutes from './propertyActions'

const meRoutes: FastifyPluginAsync = async (fastify) => {
  await fastify.register(watchlistRoutes, { prefix: '/watchlist' })
  await fastify.register(propertyActionRoutes)
}

export default meRoutes
