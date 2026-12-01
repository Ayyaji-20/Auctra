import type { FastifyRequest } from 'fastify'
import {
  AUTHENTICATION_REQUIRED,
  BadRequestError,
  UnauthorizedError
} from './errors'
import {
  isScraperPrincipal,
  type Principal,
  type ScraperPrincipal
} from '../lib/principal'

/** Who is acting and for which request; services use it for checks and audit rows. */
export type RequestActor = {
  userId: string
  requestId: string
  principal: Principal
}

export function actorPrincipal(request: FastifyRequest): Principal {
  const principal = request.principal
  if (!principal) {
    throw new UnauthorizedError('Authentication required')
  }
  return principal
}

export function actorId(request: FastifyRequest): string {
  return actorPrincipal(request).identityId
}

export function requestActor(request: FastifyRequest): RequestActor {
  const principal = actorPrincipal(request)
  return { userId: principal.identityId, requestId: request.id, principal }
}

export function requireScraperPrincipal(
  request: FastifyRequest
): ScraperPrincipal {
  const principal = request.principal
  if (!principal || !isScraperPrincipal(principal)) {
    throw new BadRequestError(
      'Scraper identity is required',
      AUTHENTICATION_REQUIRED
    )
  }
  return principal
}
