import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

export const userGroupPermissionInclude = {
  permissions: {
    include: { permission: { select: { id: true, code: true } } }
  }
} as const

export async function findUserGroupById(db: DbClient, id: string) {
  return db.userGroup.findUnique({ where: { id } })
}

export async function findUserGroupByIdWithPermissions(
  db: DbClient,
  id: string
) {
  return db.userGroup.findUnique({
    where: { id },
    include: userGroupPermissionInclude
  })
}

export async function findUserGroupCodeById(db: DbClient, id: string) {
  return db.userGroup.findUnique({
    where: { id },
    select: { code: true }
  })
}

export async function findSuperAdminGroup(db: DbClient) {
  return db.userGroup.findUnique({
    where: { code: 'SUPER_ADMIN' },
    select: { id: true, status: true }
  })
}

export async function findManyUserGroupsWithPermissions(db: DbClient) {
  return db.userGroup.findMany({
    include: userGroupPermissionInclude,
    orderBy: [{ code: 'asc' }]
  })
}

export async function findUserGroupsByIds(db: DbClient, ids: string[]) {
  return db.userGroup.findMany({
    where: { id: { in: ids } },
    select: { id: true, code: true, name: true, status: true }
  })
}

export async function createUserGroup(
  db: DbClient,
  data: { code: string; name: string; description: string | null }
) {
  return db.userGroup.create({ data })
}

export async function updateUserGroupByIdAndVersion(
  db: DbClient,
  id: string,
  version: number,
  data: Prisma.UserGroupUpdateInput
) {
  return db.userGroup.updateMany({
    where: { id, version },
    data
  })
}

export async function updateUserGroupStatusByIdVersionFrom(
  db: DbClient,
  id: string,
  version: number,
  from: 'ACTIVE' | 'DISABLED',
  to: 'ACTIVE' | 'DISABLED'
) {
  return db.userGroup.updateMany({
    where: { id, version, status: from },
    data: { status: to, version: { increment: 1 } }
  })
}

export async function bumpUserGroupVersion(
  db: DbClient,
  id: string,
  version: number
) {
  return db.userGroup.updateMany({
    where: { id, version },
    data: { version: { increment: 1 } }
  })
}

/** Holds the group row lock until the transaction ends. Throws P2025 when the group is gone. */
export async function lockUserGroupWithPermissions(db: DbClient, id: string) {
  return db.userGroup.update({
    where: { id },
    data: { updatedAt: new Date() },
    include: userGroupPermissionInclude
  })
}

export async function deleteUserGroupById(db: DbClient, id: string) {
  return db.userGroup.delete({ where: { id } })
}
