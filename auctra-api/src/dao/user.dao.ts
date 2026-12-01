import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

export const userMembershipInclude = {
  groupMemberships: {
    include: {
      group: {
        include: {
          permissions: {
            include: { permission: { select: { code: true } } }
          }
        }
      }
    }
  }
} as const

export const userPrincipalInclude = {
  groupMemberships: {
    include: {
      group: {
        include: {
          permissions: {
            include: { permission: true }
          }
        }
      }
    }
  }
} as const

export const userProfileInclude = {
  groupMemberships: {
    include: {
      group: { select: { id: true, code: true, name: true, status: true } }
    }
  }
} as const

export async function findUserById(db: DbClient, id: string) {
  return db.user.findUnique({ where: { id } })
}

export async function findUserByEmail(db: DbClient, email: string) {
  return db.user.findUnique({ where: { email } })
}

export async function findUserByIdWithMemberships(db: DbClient, id: string) {
  return db.user.findUnique({
    where: { id },
    include: userMembershipInclude
  })
}

export async function findUserByIdWithPrincipal(db: DbClient, id: string) {
  return db.user.findUnique({
    where: { id },
    include: userPrincipalInclude
  })
}

export async function findUserByIdWithProfile(db: DbClient, id: string) {
  return db.user.findUnique({
    where: { id },
    include: userProfileInclude
  })
}

export async function findManyUsersWithMemberships(db: DbClient) {
  return db.user.findMany({
    include: userMembershipInclude,
    orderBy: { createdAt: 'desc' }
  })
}

export async function findUserIdsByIds(db: DbClient, ids: string[]) {
  return db.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, userType: true }
  })
}

export async function createUser(
  db: DbClient,
  data: {
    email: string
    displayName: string
    passwordHash: string
    userType?: 'CUSTOMER' | 'ADMIN'
    isEmailVerified?: boolean
    emailVerifiedAt?: Date | null
  }
) {
  return db.user.create({ data })
}

export async function updateUserById(
  db: DbClient,
  id: string,
  data: Prisma.UserUpdateInput
) {
  return db.user.update({ where: { id }, data })
}

export async function updateUserByIdAndVersion(
  db: DbClient,
  id: string,
  version: number,
  data: Prisma.UserUpdateInput
) {
  return db.user.updateMany({
    where: { id, version },
    data
  })
}

export async function updateUserStatusByIdVersionFrom(
  db: DbClient,
  id: string,
  version: number,
  from: 'ACTIVE' | 'DISABLED',
  to: 'ACTIVE' | 'DISABLED'
) {
  return db.user.updateMany({
    where: { id, version, status: from },
    data: { status: to, version: { increment: 1 } }
  })
}
