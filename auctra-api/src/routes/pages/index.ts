import type { FastifyPluginAsync } from 'fastify'
import { parseQueryOrThrow, parseParamsOrThrow } from '../../http/validate'
import { publicHomeQuerySchema } from '../../schemas/publicHome'
import { listPublicPropertiesQuerySchema, publicPropertyParamsSchema } from '../../schemas/publicProperty'
import { getPublicHomeData } from '../../modules/discovery/publicHome.service'
import { listPublicProperties } from '../../modules/discovery/publicPropertyList.service'
import { getPublicProperty } from '../../modules/discovery/publicPropertyQuery.service'
import { renderPageTemplate } from '../../modules/rendering/pageTemplates'

// HTML pages served at the root (/, /properties, /properties/:id).
// Calls the existing discovery services directly and passes the data to Handlebars.
const pageRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/', async (request, reply) => {
    const query = parseQueryOrThrow(publicHomeQuerySchema, request.query)
    const data = await getPublicHomeData(fastify, query.location)
    reply.header('Cache-Control', 'public, max-age=60')
    return reply.type('text/html').send(renderPageTemplate('home', data))
  })

  fastify.get('/properties', async (request, reply) => {
    const query = parseQueryOrThrow(listPublicPropertiesQuerySchema, request.query)
    const data = await listPublicProperties(fastify, {}, { cursor: query.cursor })
    return reply.type('text/html').send(renderPageTemplate('catalogue', data))
  })

  fastify.get('/properties/:publicId', async (request, reply) => {
    const { publicId } = parseParamsOrThrow(publicPropertyParamsSchema, request.params)
    const data = await getPublicProperty(fastify, publicId)
    return reply.type('text/html').send(renderPageTemplate('property-detail', data))
  })
}

export default pageRoutes
