import type { FastifyPluginAsync } from 'fastify'
import { parseParamsOrThrow, parseQueryOrThrow } from '../../http/validate'
import { getPublicProperty } from '../../modules/discovery/publicPropertyQuery.service'
import { listPublicProperties } from '../../modules/discovery/publicPropertyList.service'
import { resolveLocationSlug } from '../../modules/discovery/locations.service'
import {
  listPublicPropertiesQuerySchema,
  publicPropertyParamsSchema
} from '../../schemas/publicProperty'
import { canonicalizePublicPropertyQuery } from '../../schemas/publicPropertyQueryAliases'
import { sendSuccess } from '../../http/envelope'

const publicPropertyRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/properties', async (request, reply) => {
    const rawQuery = parseQueryOrThrow(
      listPublicPropertiesQuerySchema,
      request.query
    )
    const query = canonicalizePublicPropertyQuery(rawQuery)
    const resolvedLocation = query.location
      ? await resolveLocationSlug(fastify, query.location)
      : null

    const now = new Date()
    let startsAfter = query.auctionStartsAfter
      ? new Date(query.auctionStartsAfter)
      : undefined
    let startsBefore = query.auctionStartsBefore
      ? new Date(query.auctionStartsBefore)
      : undefined

    if (query.auctionDate === 'this_week') {
      startsAfter = startsAfter ?? now
      startsBefore =
        startsBefore ?? new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)
    }

    const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000)
    const currentMonth = istNow.toISOString().slice(0, 7)
    const auctionMonth =
      query.auctionMonth ??
      (query.auctionDate === 'this_month' ? currentMonth : undefined)

    const result = await listPublicProperties(
      fastify,
      {
        query: query.q,
        locationId: resolvedLocation?.id,
        stateCode: query.stateCode,
        city: query.city,
        locality: query.locality,
        propertyType: query.propertyType,
        subType: query.subType,
        bank: query.bank,
        assetClass: query.assetClass,
        possessionStatus: query.possessionStatus,
        lat: query.lat,
        lng: query.lng,
        radiusKm: query.radiusKm,
        reservePriceMin: query.reservePriceMin,
        reservePriceMax: query.reservePriceMax,
        emdMax: query.emdMax,
        auctionStartsAfter: startsAfter,
        auctionStartsBefore: startsBefore,
        upcomingOnly: query.upcomingOnly,
        furnishing: query.furnishing,
        floor: query.floor,
        totalFloors: query.totalFloors,
        rooms: query.rooms,
        amenities: query.amenities,
        waterAvailability: query.waterAvailability,
        electricityStatus: query.electricityStatus,
        listedWithinDays: query.listedWithinDays,
        auctionMonth: auctionMonth,
        sort: query.sort
      },
      { cursor: query.cursor, limit: query.limit }
    )
    return sendSuccess(
      reply,
      {
        items: result.items,
        total: result.total,
        totalCapped: result.totalCapped
      },
      200,
      {
        nextCursor: result.nextCursor,
        limit: result.limit
      }
    )
  })

  fastify.get('/properties/:publicId', async (request, reply) => {
    const params = parseParamsOrThrow(
      publicPropertyParamsSchema,
      request.params,
      { message: 'Invalid public property id' }
    )
    return sendSuccess(
      reply,
      await getPublicProperty(fastify, params.publicId),
      200
    )
  })
}

export default publicPropertyRoutes
