import type { PrismaClient } from '@prisma/client'
import type { TestApp } from './buildTestApp'
import {
  createUserWithPassword,
  loginAsAdminHeader,
  loginHeaders,
  TEST_USER_PASSWORD
} from './authSession'
import { Permission } from '../../src/modules/access/permissions'
import { OPERATOR_EMAILS, testEmail } from './testDatabase'

export type GroupCode =
  | 'SUPER_ADMIN'
  | 'PROPERTY_OPERATIONS'
  | 'PROPERTY_PUBLISHER'
  | 'LEAD_OPERATIONS'

const SEEDED_GROUP_EMAILS: Record<Exclude<GroupCode, 'SUPER_ADMIN'>, string> = {
  PROPERTY_OPERATIONS: OPERATOR_EMAILS.PROPERTY_OPERATIONS,
  PROPERTY_PUBLISHER: OPERATOR_EMAILS.PROPERTY_PUBLISHER,
  LEAD_OPERATIONS: OPERATOR_EMAILS.LEAD_OPERATIONS
}

export async function getGroupIdByCode(
  prisma: PrismaClient,
  groupCode: string
): Promise<string> {
  const group = await prisma.userGroup.findUniqueOrThrow({
    where: { code: groupCode }
  })
  return group.id
}

export async function getPermissionIdByCode(
  prisma: PrismaClient,
  permissionCode: Permission
): Promise<string> {
  const permission = await prisma.permission.findUniqueOrThrow({
    where: { code: permissionCode }
  })
  return permission.id
}

export async function assignUserToGroup(
  prisma: PrismaClient,
  userId: string,
  groupCode: string
): Promise<void> {
  const groupId = await getGroupIdByCode(prisma, groupCode)
  await prisma.userGroupMember.upsert({
    where: { userId_groupId: { userId, groupId } },
    update: {},
    create: { userId, groupId }
  })
}

export async function createUserInGroup(
  app: TestApp,
  data: {
    email?: string
    displayName?: string
    groupCode: string
    password?: string
  }
) {
  const user = await createUserWithPassword(app.prisma, {
    email: data.email ?? testEmail(data.groupCode.toLowerCase()),
    displayName: data.displayName ?? data.groupCode,
    password: data.password
  })
  await assignUserToGroup(app.prisma, user.id, data.groupCode)
  return user
}

export async function assignUserToGroupViaApi(
  app: TestApp,
  adminAuth: Record<string, string>,
  userId: string,
  groupCode: string
): Promise<void> {
  const groupId = await getGroupIdByCode(app.prisma, groupCode)
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/users/${userId}/groups`,
    headers: { 'content-type': 'application/json', ...adminAuth },
    payload: { groupId }
  })
  if (response.statusCode !== 200) {
    throw new Error(
      `assign group failed: ${response.statusCode} ${response.payload}`
    )
  }
}

export async function loginAsGroup(
  app: TestApp,
  groupCode: GroupCode
): Promise<Record<string, string>> {
  if (groupCode === 'SUPER_ADMIN') {
    return loginAsAdminHeader(app)
  }
  return loginHeaders(app, SEEDED_GROUP_EMAILS[groupCode], TEST_USER_PASSWORD)
}

export async function loginAsCreatedGroupMember(
  app: TestApp,
  groupCode: string
): Promise<{ userId: string; email: string; headers: Record<string, string> }> {
  const user = await createUserInGroup(app, { groupCode })
  return {
    userId: user.id,
    email: user.email!,
    headers: await loginHeaders(app, user.email!, TEST_USER_PASSWORD)
  }
}
