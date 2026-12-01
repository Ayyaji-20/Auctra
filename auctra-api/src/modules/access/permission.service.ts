import type { FastifyInstance } from 'fastify'
import type { Permission } from '@prisma/client'
import { NotFoundError } from '../../http/errors'
import type { PermissionOut } from '../../interfaces/access.interface'
import { normalizePermissionCode } from './constants'
import { allPermissionCodes, isPermissionCode } from './permissions'
import {
  findPermissionById,
  findPermissionsByCodes
} from '../../dao/permission.dao'

function toOut(permission: Permission): PermissionOut {
  return {
    id: permission.id,
    code: permission.code,
    description: permission.description,
    createdAt: permission.createdAt.toISOString(),
    updatedAt: permission.updatedAt.toISOString()
  }
}

// this is list enum catalog that exists in Db ( after running sync:permission , if empty)
export async function listPermissions(
  fastify: FastifyInstance
): Promise<{ items: PermissionOut[] }> {
  const permissions = await findPermissionsByCodes(
    fastify.prisma,
    allPermissionCodes()
  )
  const byCode = new Map(permissions.map((row) => [row.code, row]))
  return {
    items: allPermissionCodes()
      .map((code) => byCode.get(code))
      .filter((row): row is NonNullable<typeof row> => Boolean(row))
      .map(toOut)
  }
}

export async function getPermissionById(
  fastify: FastifyInstance,
  id: string
): Promise<PermissionOut> {
  const permission = await findPermissionById(fastify.prisma, id)
  if (!permission || !isPermissionCode(permission.code)) {
    throw new NotFoundError('Permission not found', 'PERMISSION_NOT_FOUND')
  }
  return toOut(permission)
}

export async function resolvePermissionIdsByCodes(
  fastify: FastifyInstance,
  permissionCodes: string[]
): Promise<Map<string, string>> {
  const normalized = [...new Set(permissionCodes.map(normalizePermissionCode))]
  if (normalized.length === 0) {
    return new Map()
  }

  for (const code of normalized) {
    if (!isPermissionCode(code)) {
      throw new NotFoundError('Permission not found', 'PERMISSION_NOT_FOUND')
    }
  }
  const permissions = await findPermissionsByCodes(fastify.prisma, normalized)

  if (permissions.length !== normalized.length) {
    const found = new Set(permissions.map((p) => p.code))
    const missing = normalized.filter((code) => !found.has(code))
    throw new NotFoundError(
      `Unknown permission codes: ${missing.join(', ')}`,
      'PERMISSION_NOT_FOUND'
    )
  }

  return new Map(permissions.map((p) => [p.code, p.id]))
}
