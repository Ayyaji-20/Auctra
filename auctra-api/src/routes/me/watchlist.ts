import type { FastifyPluginAsync } from 'fastify'
import { actorId } from '../../http/actor'
import { sendSuccess } from '../../http/envelope'
import { requireHumanAuth } from '../../http/guards'
import { parseParamsOrThrow } from '../../http/validate'
import {
  addToWatchlist,
  listWatchlist,
  removeFromWatchlist
} from '../../modules/me/watchlist.service'
import { watchlistPropertyParamsSchema } from '../../schemas/watchlist'

const watchlistRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/',
    { preHandler: [requireHumanAuth()] },
    async (request, reply) => {
      const result = await listWatchlist(fastify, actorId(request))
      return sendSuccess(reply, result, 200)
    }
  )

  fastify.put(
    '/:propertyPublicId',
    { preHandler: [requireHumanAuth()] },
    async (request, reply) => {
      const params = parseParamsOrThrow(
        watchlistPropertyParamsSchema,
        request.params,
        { message: 'Invalid property public id' }
      )
      const { selection, created } = await addToWatchlist(
        fastify,
        actorId(request),
        params.propertyPublicId
      )
      return sendSuccess(reply, selection, created ? 201 : 200)
    }
  )

  fastify.delete(
    '/:propertyPublicId',
    { preHandler: [requireHumanAuth()] },
    async (request, reply) => {
      const params = parseParamsOrThrow(
        watchlistPropertyParamsSchema,
        request.params,
        { message: 'Invalid property public id' }
      )
      await removeFromWatchlist(
        fastify,
        actorId(request),
        params.propertyPublicId
      )
      return reply.code(204).send()
    }
  )
}

export default watchlistRoutes
