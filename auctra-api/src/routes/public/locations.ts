import type { FastifyPluginAsync } from 'fastify'
import { parseQueryOrThrow } from '../../http/validate'
import { listLocationsQuerySchema } from '../../schemas/publicLocations'
import { listLocations } from '../../modules/discovery/locations.service'
import { sendSuccess } from '../../http/envelope'

const locationRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/locations', async (request, reply) => {
    const query = parseQueryOrThrow(listLocationsQuerySchema, request.query, {
      message: 'Invalid search query.',
      code: 'VALIDATION_ERROR'
    })
    const result = await listLocations(fastify, query.q)
    reply.header('Cache-Control', 'public, max-age=300')
    return sendSuccess(reply, result, 200)
  })
}

export default locationRoutes
