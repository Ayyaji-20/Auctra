import type { FastifyPluginAsync } from 'fastify'
import { actorId } from '../../http/actor'
import {
  parseParamsOrThrow,
  parseRequestBodyOrThrow
} from '../../http/validate'
import { sendSuccess } from '../../http/envelope'
import { requirePermission } from '../../http/guards'
import { Permission } from '../../modules/access/permissions'
import {
  disableScraper,
  enableScraper,
  getScraperById,
  listScrapers,
  registerScraper,
  updateScraperSchedule
} from '../../modules/scrapers/scraper.service'
import { idParamSchema, versionBodySchema } from '../../schemas/shared'
import {
  registerScraperBodySchema,
  updateScraperScheduleBodySchema
} from '../../schemas/scrapers'

const scraperRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/',
    { preHandler: requirePermission(Permission.ScraperManage) },
    async (_request, reply) => {
      const data = await listScrapers(fastify)
      return sendSuccess(reply, data)
    }
  )

  fastify.get(
    '/:id',
    { preHandler: requirePermission(Permission.ScraperManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid scraper id',
        code: 'INVALID_SCRAPER_ID'
      })
      const scraper = await getScraperById(fastify, params.id)
      return sendSuccess(reply, scraper)
    }
  )

  fastify.post(
    '/',
    { preHandler: requirePermission(Permission.ScraperManage) },
    async (request, reply) => {
      const body = parseRequestBodyOrThrow(
        registerScraperBodySchema,
        request.body
      )
      const scraper = await registerScraper(fastify, body, actorId(request))
      return sendSuccess(reply, scraper, 201)
    }
  )

  fastify.post(
    '/:id/disable',
    { preHandler: requirePermission(Permission.ScraperManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid scraper id',
        code: 'INVALID_SCRAPER_ID'
      })
      const body = parseRequestBodyOrThrow(versionBodySchema, request.body)
      const scraper = await disableScraper(
        fastify,
        params.id,
        body.version,
        actorId(request)
      )
      return sendSuccess(reply, scraper)
    }
  )

  fastify.post(
    '/:id/enable',
    { preHandler: requirePermission(Permission.ScraperManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid scraper id',
        code: 'INVALID_SCRAPER_ID'
      })
      const body = parseRequestBodyOrThrow(versionBodySchema, request.body)
      const scraper = await enableScraper(
        fastify,
        params.id,
        body.version,
        actorId(request)
      )
      return sendSuccess(reply, scraper)
    }
  )

  fastify.patch(
    '/:id',
    { preHandler: requirePermission(Permission.ScraperManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid scraper id',
        code: 'INVALID_SCRAPER_ID'
      })
      const body = parseRequestBodyOrThrow(
        updateScraperScheduleBodySchema,
        request.body
      )
      const scraper = await updateScraperSchedule(
        fastify,
        params.id,
        body,
        actorId(request)
      )
      return sendSuccess(reply, scraper)
    }
  )
}

export default scraperRoutes
