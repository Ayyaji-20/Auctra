import type { FastifyInstance } from 'fastify'
import type { Source } from '@prisma/client'
import {
  BadRequestError,
  ConflictError,
  NotFoundError
} from '../../http/errors'
import { isPrismaUniqueConstraintError } from '../../infra/prismaErrors'
import type {
  CreateSourceInput,
  SourceOut
} from '../../interfaces/source.interface'
import {
  createSource as insertSource,
  findManySources,
  findSourceById,
  updateSourceStatusByIdVersionFrom
} from '../../dao/source.dao'
import { deriveCodeFromName } from '../access/deriveCode'
import { SOURCE_CODE_PATTERN } from '../access/constants'

function toOut(source: Source): SourceOut {
  return {
    id: source.id,
    code: source.code,
    name: source.name,
    baseUrl: source.baseUrl,
    description: source.description,
    status: source.status,
    version: source.version,
    createdAt: source.createdAt.toISOString(),
    updatedAt: source.updatedAt.toISOString()
  }
}

function assertDerivedSourceCode(name: string): string {
  const code = deriveCodeFromName(name)
  if (!SOURCE_CODE_PATTERN.test(code)) {
    throw new BadRequestError(
      'Source name must derive to uppercase letters, digits, or underscore',
      'INVALID_SOURCE_CODE'
    )
  }
  return code
}

function assertHttpsUrl(baseUrl: string): string {
  let parsed: URL
  try {
    parsed = new URL(baseUrl)
  } catch {
    throw new BadRequestError('Invalid source URL', 'INVALID_SOURCE_URL')
  }
  if (parsed.protocol !== 'https:') {
    throw new BadRequestError('Source URL must use HTTPS', 'INVALID_SOURCE_URL')
  }
  return parsed.toString()
}

export async function listReadableSources(
  fastify: FastifyInstance
): Promise<{ items: Array<{ id: string; code: string; name: string }> }> {
  const sources = await findManySources(fastify.prisma)
  return {
    items: sources.map((source) => ({
      id: source.id,
      code: source.code,
      name: source.name
    }))
  }
}

export async function listSources(
  fastify: FastifyInstance
): Promise<{ items: SourceOut[] }> {
  const sources = await findManySources(fastify.prisma)
  return { items: sources.map(toOut) }
}

export async function getSourceById(
  fastify: FastifyInstance,
  id: string
): Promise<SourceOut> {
  const source = await findSourceById(fastify.prisma, id)
  if (!source) {
    throw new NotFoundError('Source not found', 'SOURCE_NOT_FOUND')
  }
  return toOut(source)
}

export async function createSource(
  fastify: FastifyInstance,
  input: CreateSourceInput,
  actorId: string
): Promise<SourceOut> {
  const name = input.name.trim()
  const code = assertDerivedSourceCode(name)
  const baseUrl = assertHttpsUrl(input.baseUrl.trim())

  try {
    const source = await insertSource(fastify.prisma, {
      code,
      name,
      baseUrl,
      description: input.description?.trim() || null,
      createdById: actorId,
      updatedById: actorId
    })
    fastify.log.info(
      {
        sourceId: source.id,
        code: source.code,
        actorId,
        action: 'SOURCE_CREATED'
      },
      'source created'
    )
    return toOut(source)
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      throw new ConflictError(
        'Source code already exists',
        'SOURCE_CODE_EXISTS'
      )
    }
    throw error
  }
}

export async function disableSource(
  fastify: FastifyInstance,
  id: string,
  version: number,
  actorId: string
): Promise<SourceOut> {
  return transitionSource(fastify, id, version, actorId, 'ACTIVE', 'DISABLED')
}

export async function enableSource(
  fastify: FastifyInstance,
  id: string,
  version: number,
  actorId: string
): Promise<SourceOut> {
  return transitionSource(fastify, id, version, actorId, 'DISABLED', 'ACTIVE')
}

async function transitionSource(
  fastify: FastifyInstance,
  id: string,
  version: number,
  actorId: string,
  from: 'ACTIVE' | 'DISABLED',
  to: 'ACTIVE' | 'DISABLED'
): Promise<SourceOut> {
  const result = await updateSourceStatusByIdVersionFrom(
    fastify.prisma,
    id,
    version,
    from,
    to,
    actorId
  )

  if (result.count === 1) {
    return getSourceById(fastify, id)
  }

  const current = await findSourceById(fastify.prisma, id)
  if (!current) {
    throw new NotFoundError('Source not found', 'SOURCE_NOT_FOUND')
  }
  if (current.version !== version) {
    throw new ConflictError('Source version conflict', 'VERSION_CONFLICT')
  }
  throw new ConflictError(
    `Source cannot transition from ${current.status} to ${to}`,
    'SOURCE_STATE_CONFLICT'
  )
}
