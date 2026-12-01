import { timingSafeEqual } from 'node:crypto'
import fp from 'fastify-plugin'
import type { FastifyRequest, preHandlerHookHandler } from 'fastify'
import { env } from '../config/env'
import type { Principal } from '../lib/principal'
import { ForbiddenError, RateLimitError, UnauthorizedError } from './errors'
import { hasAnyPermission, hasPermission } from '../lib/authorization'
import { Permission } from '../modules/access/permissions'
import {
  clearAuthFailures,
  isAuthRateLimited,
  recordAuthFailure
} from '../lib/rateLimit'
import { parseBearerCredential } from '../lib/scraperCredential'
import {
  resolveScraperPrincipal,
  type ScraperAuthOptions
} from '../modules/auth/auth.service'
import { resolveHumanPrincipalFromRequest } from '../modules/auth/humanAuth.service'

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal | null
  }
}

export default fp(async (fastify) => {
  fastify.decorateRequest('principal', null)
})

function authRateLimitKey(request: FastifyRequest, keyId: string): string {
  return `${request.ip}:${keyId}`
}

async function authenticateParsedScraper(
  request: FastifyRequest,
  parsed: { keyId: string; secret: string },
  options: ScraperAuthOptions = {}
): Promise<Principal> {
  const rateLimitKey = authRateLimitKey(request, parsed.keyId)
  if (await isAuthRateLimited(request.server.prisma, rateLimitKey)) {
    throw new RateLimitError()
  }

  const result = await resolveScraperPrincipal(
    request.server.prisma,
    parsed.keyId,
    parsed.secret,
    options
  )

  if (!result.ok) {
    if (result.reason === 'unauthenticated') {
      await recordAuthFailure(request.server.prisma, rateLimitKey)
      throw new UnauthorizedError('Authentication required')
    }
    if (result.reason === 'scraper_disabled') {
      throw new ForbiddenError('Scraper disabled', 'SCRAPER_DISABLED')
    }
    throw new ForbiddenError('Source not allowed', 'SOURCE_NOT_ALLOWED')
  }

  await clearAuthFailures(request.server.prisma, rateLimitKey)
  return result.principal
}

// this is used to parse scraper key and secret from the request header as bearer token
function parseScraperBearer(request: FastifyRequest) {
  const authorization = request.headers.authorization
  return parseBearerCredential(
    typeof authorization === 'string' ? authorization : undefined
  )
}

async function authenticateActiveHuman(
  request: FastifyRequest
): Promise<Principal> {
  const principal = await resolveHumanPrincipalFromRequest(
    request.server.prisma,
    request
  )
  if (!principal) {
    throw new UnauthorizedError('Authentication required')
  }
  if (principal.status !== 'ACTIVE') {
    throw new ForbiddenError('Account disabled', 'ACCOUNT_DISABLED')
  }
  return principal
}

/** For rules a preHandler cannot express (they depend on the query or the loaded record). */
export function forbidUnless(allowed: boolean): void {
  if (!allowed) {
    throw new ForbiddenError('Insufficient permissions', 'FORBIDDEN')
  }
}

function attachPrincipal(request: FastifyRequest, principal: Principal): void {
  request.principal = principal
  request.log = request.log.child({
    actorType: principal.identityType,
    actorId: principal.identityId,
    ...(principal.sourceId ? { sourceId: principal.sourceId } : {})
  })
}

type PrincipalCheck = (principal: Principal) => boolean

function humanGuard(isAllowed?: PrincipalCheck): preHandlerHookHandler {
  return async function guard(request: FastifyRequest) {
    const principal = await authenticateActiveHuman(request)
    forbidUnless(!isAllowed || isAllowed(principal))
    attachPrincipal(request, principal)
  }
}

function scraperGuard(
  permissionCode: Permission,
  options: ScraperAuthOptions = {}
): preHandlerHookHandler {
  return async function guard(request: FastifyRequest) {
    const parsed = parseScraperBearer(request)
    if (!parsed) {
      throw new UnauthorizedError('Authentication required')
    }
    const principal = await authenticateParsedScraper(request, parsed, options)
    forbidUnless(hasPermission(principal, permissionCode))
    attachPrincipal(request, principal)
  }
}

export function requireHumanAuth(): preHandlerHookHandler {
  return humanGuard()
}

export function requirePermission(
  permissionCode: Permission
): preHandlerHookHandler {
  return humanGuard((principal) => hasPermission(principal, permissionCode))
}

export function requireAnyPermission(
  permissionCodes: Permission[]
): preHandlerHookHandler {
  return humanGuard((principal) => hasAnyPermission(principal, permissionCodes))
}

export function requireScraper(
  permissionCode: Permission
): preHandlerHookHandler {
  return scraperGuard(permissionCode)
}

/** Disabled scrapers may still read their own config. */
export function requireScraperConfigRead(): preHandlerHookHandler {
  return scraperGuard(Permission.IngestionRead, { allowDisabledScraper: true })
}

/** Scraper bearer if one is present, otherwise a human with ingestion:read. */
export function requireIngestionRead(): preHandlerHookHandler {
  return async function guard(request: FastifyRequest) {
    const parsed = parseScraperBearer(request)
    const principal = parsed
      ? await authenticateParsedScraper(request, parsed)
      : await authenticateActiveHuman(request)
    forbidUnless(hasPermission(principal, Permission.IngestionRead))
    attachPrincipal(request, principal)
  }
}

// this is used to authenticate the cron secret
export function requireCronSecret(): preHandlerHookHandler {
  return async function guard(request: FastifyRequest) {
    const expected = env.NEWSLETTER_TRIGGER_SECRET
    const provided = request.headers['x-cron-secret']
    if (
      !expected ||
      typeof provided !== 'string' ||
      !constantTimeEquals(provided, expected)
    ) {
      throw new UnauthorizedError('Authentication required')
    }
  }
}

function constantTimeEquals(a: string, b: string): boolean {
  const aBuf = Buffer.from(a)
  const bBuf = Buffer.from(b)
  return aBuf.length === bBuf.length && timingSafeEqual(aBuf, bBuf)
}
