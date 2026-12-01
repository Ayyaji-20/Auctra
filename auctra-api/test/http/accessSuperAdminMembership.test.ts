import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import {
  createUserWithPassword,
  loginAsAdminHeader,
  loginHeaders,
  TEST_USER_PASSWORD
} from '../helpers/authSession'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { Permission } from '../../src/modules/access/permissions'

describe('Super Admin membership protection', () => {
  let app!: TestApp
  let adminAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminAuth = await loginAsAdminHeader(app)
  })

  afterAll(async () => {
    await app.close()
  })

  it('blocks AccessManage-only users from granting SUPER_ADMIN membership', async () => {
    let accessGroupId: string | undefined
    let superAdminGroupId: string | undefined
    const createdUserIds: string[] = []

    try {
      const groupResponse = await app.inject({
        method: 'POST',
        url: '/api/v1/groups',
        headers: { 'content-type': 'application/json', ...adminAuth },
        payload: { name: `RBAC Access Manager ${randomUUID()}` }
      })
      const group = expectSuccessEnvelope(groupResponse, 201).data as {
        id: string
      }
      accessGroupId = group.id

      const permissionResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/groups/${group.id}/permissions`,
        headers: { 'content-type': 'application/json', ...adminAuth },
        payload: { permissionCode: Permission.AccessManage }
      })
      expectSuccessEnvelope(permissionResponse, 200)

      const actorEmail = `rbac-actor-${randomUUID()}@auctra.test`
      const actor = await createUserWithPassword(app.prisma, {
        email: actorEmail,
        displayName: 'Access Manager Test',
        password: TEST_USER_PASSWORD,
        userType: 'ADMIN'
      })
      createdUserIds.push(actor.id)

      await app.prisma.userGroupMember.create({
        data: { userId: actor.id, groupId: group.id }
      })

      const actorAuth = await loginHeaders(app, actorEmail, TEST_USER_PASSWORD)

      const singleTarget = await createUserWithPassword(app.prisma, {
        email: `rbac-single-${randomUUID()}@auctra.test`,
        displayName: 'Single Assignment Target',
        password: TEST_USER_PASSWORD,
        userType: 'ADMIN'
      })
      createdUserIds.push(singleTarget.id)

      const bulkTarget = await createUserWithPassword(app.prisma, {
        email: `rbac-bulk-${randomUUID()}@auctra.test`,
        displayName: 'Bulk Assignment Target',
        password: TEST_USER_PASSWORD,
        userType: 'ADMIN'
      })
      createdUserIds.push(bulkTarget.id)

      const superAdminGroup = await app.prisma.userGroup.findUniqueOrThrow({
        where: { code: 'SUPER_ADMIN' },
        select: { id: true }
      })
      superAdminGroupId = superAdminGroup.id

      const singleResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/users/${singleTarget.id}/groups`,
        headers: { 'content-type': 'application/json', ...actorAuth },
        payload: { groupId: superAdminGroup.id }
      })

      const bulkResponse = await app.inject({
        method: 'POST',
        url: `/api/v1/groups/${superAdminGroup.id}/members`,
        headers: { 'content-type': 'application/json', ...actorAuth },
        payload: { userIds: [bulkTarget.id] }
      })

      expectErrorEnvelope(
        singleResponse,
        403,
        'SUPER_ADMIN_MEMBERSHIP_FORBIDDEN'
      )
      expectErrorEnvelope(bulkResponse, 403, 'SUPER_ADMIN_MEMBERSHIP_FORBIDDEN')

      const unauthorizedMemberships = await app.prisma.userGroupMember.findMany(
        {
          where: {
            groupId: superAdminGroup.id,
            userId: { in: [singleTarget.id, bulkTarget.id] }
          }
        }
      )

      expect(unauthorizedMemberships).toEqual([])

      const deniedEmail = `rbac-create-denied-${randomUUID()}@auctra.test`
      const deniedCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/users',
        headers: { 'content-type': 'application/json', ...actorAuth },
        payload: {
          email: deniedEmail,
          displayName: 'Denied Super Admin',
          password: TEST_USER_PASSWORD,
          groupIds: [superAdminGroup.id]
        }
      })
      expectErrorEnvelope(deniedCreate, 403, 'SUPER_ADMIN_MEMBERSHIP_FORBIDDEN')
      expect(
        await app.prisma.user.findUnique({ where: { email: deniedEmail } })
      ).toBeNull()

      const authorizedCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/users',
        headers: { 'content-type': 'application/json', ...adminAuth },
        payload: {
          email: `rbac-create-allowed-${randomUUID()}@auctra.test`,
          displayName: 'Allowed Super Admin',
          password: TEST_USER_PASSWORD,
          groupIds: [superAdminGroup.id]
        }
      })
      const created = expectSuccessEnvelope(authorizedCreate, 201).data as {
        id: string
        groupCodes: string[]
      }
      createdUserIds.push(created.id)
      expect(created.groupCodes).toEqual(['SUPER_ADMIN'])

      // An ordinary access manager cannot revoke Super Admin membership.
      // An authorized Super Admin must still be able to revoke it.
      const authorizedAdd = await app.inject({
        method: 'POST',
        url: `/api/v1/users/${singleTarget.id}/groups`,
        headers: { 'content-type': 'application/json', ...adminAuth },
        payload: { groupId: superAdminGroup.id }
      })
      expectSuccessEnvelope(authorizedAdd, 200)

      const deniedRevoke = await app.inject({
        method: 'DELETE',
        url: `/api/v1/users/${singleTarget.id}/groups/${superAdminGroup.id}`,
        headers: actorAuth
      })
      expectErrorEnvelope(deniedRevoke, 403, 'SUPER_ADMIN_MEMBERSHIP_FORBIDDEN')

      const authorizedRevoke = await app.inject({
        method: 'DELETE',
        url: `/api/v1/users/${singleTarget.id}/groups/${superAdminGroup.id}`,
        headers: adminAuth
      })
      expectSuccessEnvelope(authorizedRevoke, 200)

      const remainingMembership = await app.prisma.userGroupMember.findUnique({
        where: {
          userId_groupId: {
            userId: singleTarget.id,
            groupId: superAdminGroup.id
          }
        }
      })
      expect(remainingMembership).toBeNull()
    } finally {
      const groupIds = [accessGroupId, superAdminGroupId].filter(
        (id): id is string => Boolean(id)
      )

      if (createdUserIds.length > 0 && groupIds.length > 0) {
        await app.prisma.userGroupMember.deleteMany({
          where: {
            userId: { in: createdUserIds },
            groupId: { in: groupIds }
          }
        })
      }

      if (accessGroupId) {
        await app.prisma.userGroupPermission.deleteMany({
          where: { groupId: accessGroupId }
        })
        await app.prisma.userGroup.deleteMany({
          where: { id: accessGroupId }
        })
      }
    }
  })
})
