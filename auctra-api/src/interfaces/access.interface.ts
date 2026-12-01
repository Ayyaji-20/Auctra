export type PermissionOut = {
  id: string
  code: string
  description: string | null
  createdAt: string
  updatedAt: string
}

export type GroupOut = {
  id: string
  code: string
  name: string
  description: string | null
  status: string
  version: number
  permissionIds: string[]
  permissionCodes: string[]
  createdAt: string
  updatedAt: string
}

export type BulkAddGroupPermissionsOut = {
  added: string[]
  skippedPermissionCodes: string[]
  group: GroupOut
}

export type VersionedTransitionInput = {
  version: number
}

export type GroupMemberOut = {
  userId: string
  groupId: string
  email: string | null
  phone: string | null
  displayName: string | null
  userStatus: string
  assignedBy: string | null
  assignedAt: string
}

export type BulkAssignGroupMembersOut = {
  added: GroupMemberOut[]
  skippedUserIds: string[]
}

export type HumanProfileGroupOut = {
  id: string
  code: string
  name: string
}

export type HumanProfileOut = {
  id: string
  email: string | null
  phone: string | null
  displayName: string | null
  status: string
  userType?: string
  groupCodes?: string[]
  groups?: HumanProfileGroupOut[]
  permissions?: string[]
}
