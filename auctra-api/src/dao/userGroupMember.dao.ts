import type { DbClient } from '../infra/db'

export const groupMemberInclude = {
  user: {
    select: {
      id: true,
      email: true,
      phone: true,
      displayName: true,
      status: true
    }
  }
} as const

export async function countUserGroupMembers(db: DbClient, groupId: string) {
  return db.userGroupMember.count({ where: { groupId } })
}

export async function countActiveSuperAdminMembers(
  db: DbClient,
  groupId: string,
  excludeUserId?: string
) {
  return db.userGroupMember.count({
    where: {
      groupId,
      user: { status: 'ACTIVE' },
      ...(excludeUserId ? { userId: { not: excludeUserId } } : {})
    }
  })
}

export async function countGroupsForUser(db: DbClient, userId: string) {
  return db.userGroupMember.count({ where: { userId } })
}

export async function findActiveGroupsForUser(db: DbClient, userId: string) {
  return db.userGroupMember.findMany({
    where: { userId, group: { status: 'ACTIVE' } },
    select: { groupId: true, group: { select: { id: true, code: true } } }
  })
}

export async function findUserGroupMember(
  db: DbClient,
  userId: string,
  groupId: string
) {
  return db.userGroupMember.findUnique({
    where: { userId_groupId: { userId, groupId } }
  })
}

export async function findGroupMembers(db: DbClient, groupId: string) {
  return db.userGroupMember.findMany({
    where: { groupId },
    include: groupMemberInclude,
    orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }]
  })
}

export async function findGroupMemberUserIds(
  db: DbClient,
  groupId: string,
  userIds: string[]
) {
  return db.userGroupMember.findMany({
    where: { groupId, userId: { in: userIds } },
    select: { userId: true }
  })
}

export async function findGroupMembersByUserIds(
  db: DbClient,
  groupId: string,
  userIds: string[]
) {
  return db.userGroupMember.findMany({
    where: { groupId, userId: { in: userIds } },
    include: groupMemberInclude,
    orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }]
  })
}

export async function createUserGroupMember(
  db: DbClient,
  data: { userId: string; groupId: string; assignedBy: string }
) {
  return db.userGroupMember.create({ data })
}

export async function createUserGroupMembers(
  db: DbClient,
  data: Array<{ userId: string; groupId: string; assignedBy: string }>
) {
  return db.userGroupMember.createMany({ data })
}

export async function deleteUserGroupMember(
  db: DbClient,
  userId: string,
  groupId: string
) {
  return db.userGroupMember.deleteMany({ where: { userId, groupId } })
}
