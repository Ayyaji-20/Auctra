import type { FastifyInstance } from 'fastify'
import type { Scraper, ScraperCredential } from '@prisma/client'
import {
  BadRequestError,
  ConflictError,
  NotFoundError
} from '../../http/errors'
import { isPrismaUniqueConstraintError } from '../../infra/prismaErrors'
import {
  generateScraperCredential,
  hashSecret
} from '../../lib/scraperCredential'
import type {
  RegisterScraperInput,
  ScraperCreatedOut,
  ScraperCredentialOut,
  ScraperOut,
  UpdateScraperScheduleInput
} from '../../interfaces/scraper.interface'
import { findSourceById } from '../../dao/source.dao'
import { deriveCodeFromName } from '../access/deriveCode'
import { SCRAPER_CODE_PATTERN } from '../access/constants'
import {
  createScraper,
  findManyScrapersWithCredentials,
  findScraperById,
  findScraperByIdWithCredentials,
  updateScraperByIdAndVersion,
  updateScraperStatusByIdVersionFrom
} from '../../dao/scraper.dao'
import { createScraperCredential } from '../../dao/scraperCredential.dao'

type ScraperWithCredentials = Scraper & { credentials: ScraperCredential[] }

function credentialToOut(credential: ScraperCredential): ScraperCredentialOut {
  return {
    keyId: credential.keyId,
    status: credential.status,
    issuedAt: credential.issuedAt.toISOString(),
    expiresAt: credential.expiresAt?.toISOString() ?? null,
    revokedAt: credential.revokedAt?.toISOString() ?? null
  }
}

function toOut(scraper: ScraperWithCredentials): ScraperOut {
  return {
    id: scraper.id,
    sourceId: scraper.sourceId,
    code: scraper.code,
    name: scraper.name,
    description: scraper.description,
    contractVersion: scraper.contractVersion,
    status: scraper.status,
    version: scraper.version,
    nextRunAt: scraper.nextRunAt?.toISOString() ?? null,
    scheduleIntervalSeconds: scraper.scheduleIntervalSeconds,
    createdAt: scraper.createdAt.toISOString(),
    updatedAt: scraper.updatedAt.toISOString(),
    credentials: scraper.credentials.map(credentialToOut)
  }
}

export async function listScrapers(
  fastify: FastifyInstance
): Promise<{ items: ScraperOut[] }> {
  const scrapers = await findManyScrapersWithCredentials(fastify.prisma)
  return { items: scrapers.map(toOut) }
}

export async function getScraperById(
  fastify: FastifyInstance,
  id: string
): Promise<ScraperOut> {
  const scraper = await findScraperByIdWithCredentials(fastify.prisma, id)
  if (!scraper) {
    throw new NotFoundError('Scraper not found', 'SCRAPER_NOT_FOUND')
  }
  return toOut(scraper)
}

export async function registerScraper(
  fastify: FastifyInstance,
  input: RegisterScraperInput,
  actorId: string
): Promise<ScraperCreatedOut> {
  const source = await findSourceById(fastify.prisma, input.sourceId)
  if (!source) {
    throw new NotFoundError('Source not found', 'SOURCE_NOT_FOUND')
  }
  if (source.status !== 'ACTIVE') {
    throw new BadRequestError('Source is disabled', 'SOURCE_DISABLED')
  }

  const name = input.name.trim()
  const code = deriveCodeFromName(name, 80)
  if (!SCRAPER_CODE_PATTERN.test(code)) {
    throw new BadRequestError(
      'Scraper name must derive to uppercase letters, digits, or underscore',
      'INVALID_SCRAPER_CODE'
    )
  }

  const { keyId, secret } = generateScraperCredential()
  const secretHash = await hashSecret(secret)

  try {
    const created = await fastify.prisma.$transaction(async (tx) => {
      const scraper = await createScraper(tx, {
        sourceId: source.id,
        code,
        name,
        description: input.description?.trim() || null,
        contractVersion: input.contractVersion?.trim() || '1.0',
        createdById: actorId,
        updatedById: actorId
      })

      const credential = await createScraperCredential(tx, {
        scraperId: scraper.id,
        keyId,
        secretHash,
        createdById: actorId
      })

      return { scraper, credential }
    })

    fastify.log.info(
      {
        scraperId: created.scraper.id,
        sourceId: created.scraper.sourceId,
        keyId: created.credential.keyId,
        actorId,
        action: 'SCRAPER_REGISTERED'
      },
      'scraper registered'
    )

    return {
      ...toOut({
        ...created.scraper,
        credentials: [created.credential]
      }),
      credential: {
        ...credentialToOut(created.credential),
        secret
      }
    }
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      throw new ConflictError(
        'Scraper code already exists for this source',
        'SCRAPER_CODE_EXISTS'
      )
    }
    throw error
  }
}

export async function disableScraper(
  fastify: FastifyInstance,
  id: string,
  version: number,
  actorId: string
): Promise<ScraperOut> {
  return transitionScraper(fastify, id, version, actorId, 'ACTIVE', 'DISABLED')
}

export async function enableScraper(
  fastify: FastifyInstance,
  id: string,
  version: number,
  actorId: string
): Promise<ScraperOut> {
  return transitionScraper(fastify, id, version, actorId, 'DISABLED', 'ACTIVE')
}

async function transitionScraper(
  fastify: FastifyInstance,
  id: string,
  version: number,
  actorId: string,
  from: 'ACTIVE' | 'DISABLED',
  to: 'ACTIVE' | 'DISABLED'
): Promise<ScraperOut> {
  const result = await updateScraperStatusByIdVersionFrom(
    fastify.prisma,
    id,
    version,
    from,
    to,
    actorId
  )

  if (result.count === 1) {
    return getScraperById(fastify, id)
  }

  const current = await findScraperById(fastify.prisma, id)
  if (!current) {
    throw new NotFoundError('Scraper not found', 'SCRAPER_NOT_FOUND')
  }
  if (current.version !== version) {
    throw new ConflictError('Scraper version conflict', 'VERSION_CONFLICT')
  }
  throw new ConflictError(
    `Scraper cannot transition from ${current.status} to ${to}`,
    'SCRAPER_STATE_CONFLICT'
  )
}

export async function updateScraperSchedule(
  fastify: FastifyInstance,
  id: string,
  input: UpdateScraperScheduleInput,
  actorId: string
): Promise<ScraperOut> {
  if (
    input.nextRunAt === undefined &&
    input.scheduleIntervalSeconds === undefined
  ) {
    throw new BadRequestError(
      'At least one schedule field is required',
      'INVALID_REQUEST'
    )
  }

  const data: {
    version: { increment: number }
    updatedById: string
    nextRunAt?: Date | null
    scheduleIntervalSeconds?: number
  } = {
    version: { increment: 1 },
    updatedById: actorId
  }

  if (input.nextRunAt !== undefined) {
    data.nextRunAt = input.nextRunAt === null ? null : new Date(input.nextRunAt)
  }
  if (input.scheduleIntervalSeconds !== undefined) {
    data.scheduleIntervalSeconds = input.scheduleIntervalSeconds
  }

  const result = await updateScraperByIdAndVersion(
    fastify.prisma,
    id,
    input.version,
    data
  )

  if (result.count === 1) {
    return getScraperById(fastify, id)
  }

  const current = await findScraperById(fastify.prisma, id)
  if (!current) {
    throw new NotFoundError('Scraper not found', 'SCRAPER_NOT_FOUND')
  }
  if (current.version !== input.version) {
    throw new ConflictError('Scraper version conflict', 'VERSION_CONFLICT')
  }
  throw new ConflictError('Scraper update failed', 'SCRAPER_UPDATE_FAILED')
}
