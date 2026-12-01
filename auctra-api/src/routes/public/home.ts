import type { FastifyPluginAsync } from 'fastify'
import { parseQueryOrThrow } from '../../http/validate'
import { publicHomeQuerySchema } from '../../schemas/publicHome'
import { getPublicHomeData } from '../../modules/discovery/publicHome.service'
import { sendSuccess } from '../../http/envelope'

const homeRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/home', async (request, reply) => {
    const query = parseQueryOrThrow(publicHomeQuerySchema, request.query, {
      message: 'Invalid home query parameters.',
      code: 'VALIDATION_ERROR'
    })
    const result = await getPublicHomeData(fastify, query.location)
    reply.header('Cache-Control', 'public, max-age=60')
    return sendSuccess(reply, result, 200)
  })
}
export default homeRoutes
