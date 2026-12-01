import type { DbClient } from '../infra/db'

export async function createUserGroupPermissions(
  db: DbClient,
  data: Array<{ groupId: string; permissionId: string; assignedBy: string }>
) {
  return db.userGroupPermission.createMany({ data })
}

export async function deleteUserGroupPermissionsByGroup(
  db: DbClient,
  groupId: string
) {
  return db.userGroupPermission.deleteMany({ where: { groupId } })
}

export async function deleteUserGroupPermission(
  db: DbClient,
  groupId: string,
  permissionId: string
) {
  return db.userGroupPermission.deleteMany({
    where: { groupId, permissionId }
  })
}
