import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { loginAsAdminHeader } from '../helpers/authSession'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { getPermissionIdByCode } from '../helpers/rbac'
import { Permission } from '../../src/modules/access/permissions'

describe('groups access management', () => {
  let app!: TestApp
  let adminAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminAuth = await loginAsAdminHeader(app)
  })

  afterAll(async () => {
    await app.close()
  })

  function uniqueName(prefix: string): string {
    return `${prefix} ${randomUUID().slice(0, 8)}`
  }

  async function permissionId(code: Permission): Promise<string> {
    return getPermissionIdByCode(app.prisma, code)
  }

  async function getSuperAdminGroup() {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/groups',
      headers: adminAuth
    })
    const data = expectSuccessEnvelope(response, 200).data as {
      items: {
        id: string
        code: string
        version: number
        permissionCodes: string[]
      }[]
    }
    const group = data.items.find((g) => g.code === 'SUPER_ADMIN')
    if (!group) throw new Error('SUPER_ADMIN group missing')
    return group
  }

  it('lists fixture groups with permissions', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/groups',
      headers: adminAuth
    })
    const data = expectSuccessEnvelope(response, 200).data as {
      items: { code: string; permissionCodes: string[] }[]
    }
    const propertyOps = data.items.find((g) => g.code === 'PROPERTY_OPERATIONS')
    expect(propertyOps?.permissionCodes).toContain('candidate:review')
    const legal = data.items.find((g) => g.code === 'LEGAL')
    expect(legal?.permissionCodes).toContain('candidate:approve')
    const superAdmin = data.items.find((g) => g.code === 'SUPER_ADMIN')
    expect(superAdmin?.permissionCodes).toEqual([])
  })

  it('creates, updates, and deletes a custom group', async () => {
    const name = uniqueName('Custom Reviewer')
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/groups',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { name }
    })
    const group = expectSuccessEnvelope(created, 201).data as {
      id: string
      code: string
      version: number
      permissionCodes: string[]
    }
    expect(group.permissionCodes).toEqual([])

    const withPerm = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { permissionCode: Permission.CandidateReview }
    })
    const assigned = expectSuccessEnvelope(withPerm, 200).data as {
      permissionCodes: string[]
    }
    expect(assigned.permissionCodes).toEqual(['candidate:review'])

    const updated = await app.inject({
      method: 'PATCH',
      url: `/api/v1/groups/${group.id}`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { name: `${name} Updated`, version: group.version }
    })
    const patched = expectSuccessEnvelope(updated, 200).data as { name: string }
    expect(patched.name).toBe(`${name} Updated`)

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/v1/groups/${group.id}`,
      headers: adminAuth
    })
    expectSuccessEnvelope(deleted, 200)

    const audit = await app.prisma.auditEvent.findMany({
      where: { targetType: 'user_group', targetId: group.id }
    })
    expect(audit.map((event) => event.action).sort()).toEqual([
      'GROUP_CREATED',
      'GROUP_DELETED',
      'GROUP_PERMISSIONS_CHANGED',
      'GROUP_UPDATED'
    ])
    expect(audit.every((event) => event.actorType === 'HUMAN')).toBe(true)
    expect(audit.every((event) => event.actorUserId)).toBe(true)
    const permissions = audit.find(
      (event) => event.action === 'GROUP_PERMISSIONS_CHANGED'
    )
    expect(permissions?.beforeData).toEqual({ permissionCodes: [] })
    expect(permissions?.afterData).toEqual({
      permissionCodes: ['candidate:review']
    })
    const renamed = audit.find((event) => event.action === 'GROUP_UPDATED')
    expect(renamed?.beforeData).toMatchObject({ name })
    expect(renamed?.afterData).toMatchObject({ name: `${name} Updated` })
  })

  it('rejects permissionCodes on group create', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/groups',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        name: uniqueName('Bad Create'),
        permissionCodes: ['lead:read']
      }
    })
    expectErrorEnvelope(response, 400, 'INVALID_REQUEST_BODY')
  })

  it('blocks deleting system groups', async () => {
    const superAdmin = await getSuperAdminGroup()
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/v1/groups/${superAdmin.id}`,
      headers: adminAuth
    })
    expectErrorEnvelope(response, 403, 'GROUP_PROTECTED')
  })

  it('allows replacing Super Admin assigned permissions', async () => {
    const superAdmin = await getSuperAdminGroup()
    const response = await app.inject({
      method: 'PUT',
      url: `/api/v1/groups/${superAdmin.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        version: superAdmin.version,
        permissionCodes: [Permission.SourceManage]
      }
    })
    const updated = expectSuccessEnvelope(response, 200).data as {
      permissionCodes: string[]
      version: number
    }
    expect(updated.permissionCodes).toEqual(['source:manage'])

    const restored = await app.inject({
      method: 'PUT',
      url: `/api/v1/groups/${superAdmin.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { version: updated.version, permissionCodes: [] }
    })
    expectSuccessEnvelope(restored, 200)
  })

  it('blocks disabling SUPER_ADMIN group', async () => {
    const superAdmin = await getSuperAdminGroup()
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${superAdmin.id}/disable`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { version: superAdmin.version }
    })
    expectErrorEnvelope(response, 403, 'GROUP_PROTECTED')
  })

  it('replaces and mutates group permissions on custom group', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/groups',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { name: uniqueName('Mutable Group') }
    })
    const group = expectSuccessEnvelope(created, 201).data as {
      id: string
      version: number
    }
    const leadReadId = await permissionId(Permission.LeadRead)
    const candidateReviewId = await permissionId(Permission.CandidateReview)

    const added = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { permissionCode: Permission.LeadRead }
    })
    const withPerm = expectSuccessEnvelope(added, 200).data as {
      permissionCodes: string[]
      version: number
    }
    expect(withPerm.permissionCodes).toContain('lead:read')

    const replaced = await app.inject({
      method: 'PUT',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        version: withPerm.version,
        permissionCodes: [Permission.CandidateReview]
      }
    })
    const replacedGroup = expectSuccessEnvelope(replaced, 200).data as {
      permissionCodes: string[]
      version: number
    }
    expect(replacedGroup.permissionCodes).toEqual(['candidate:review'])

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { permissionCode: Permission.CandidateReview }
    })
    const empty = expectSuccessEnvelope(removed, 200).data as {
      permissionCodes: string[]
    }
    expect(empty.permissionCodes).toEqual([])

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/groups/${group.id}`,
      headers: adminAuth
    })
  })

  it('bulk-adds group permissions and skips already assigned codes', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/groups',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { name: uniqueName('Bulk Permissions Group') }
    })
    const group = expectSuccessEnvelope(created, 201).data as { id: string }

    const first = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        permissionCodes: [Permission.CandidateReview, Permission.LeadRead]
      }
    })
    const firstBody = expectSuccessEnvelope(first, 200).data as {
      added: string[]
      skippedPermissionCodes: string[]
      group: { permissionCodes: string[] }
    }
    expect(firstBody.added.sort()).toEqual(
      [Permission.CandidateReview, Permission.LeadRead].sort()
    )
    expect(firstBody.skippedPermissionCodes).toEqual([])
    expect(firstBody.group.permissionCodes.sort()).toEqual([
      'candidate:review',
      'lead:read'
    ])

    const second = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        permissionCodes: [Permission.CandidateReview, Permission.SourceManage]
      }
    })
    const secondBody = expectSuccessEnvelope(second, 200).data as {
      added: string[]
      skippedPermissionCodes: string[]
      group: { permissionCodes: string[] }
    }
    expect(secondBody.added).toEqual([Permission.SourceManage])
    expect(secondBody.skippedPermissionCodes).toEqual([
      Permission.CandidateReview
    ])
    expect(secondBody.group.permissionCodes.sort()).toEqual([
      'candidate:review',
      'lead:read',
      'source:manage'
    ])

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/groups/${group.id}`,
      headers: adminAuth
    })
  })

  it('rejects unknown permission enum codes in a bulk add', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/groups',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { name: uniqueName('Unknown Permission Group') }
    })
    const group = expectSuccessEnvelope(created, 201).data as { id: string }

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        permissionCodes: [Permission.CandidateReview, 'invalid:permission:code']
      }
    })
    expectErrorEnvelope(response, 400, 'INVALID_REQUEST_BODY')

    const listed = await app.inject({
      method: 'GET',
      url: `/api/v1/groups/${group.id}`,
      headers: adminAuth
    })
    const listedGroup = expectSuccessEnvelope(listed, 200).data as {
      permissionCodes: string[]
    }
    expect(listedGroup.permissionCodes).toEqual([])

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/groups/${group.id}`,
      headers: adminAuth
    })
  })

  it('lists group members and bulk assigns users', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/groups',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { name: uniqueName('Members Group') }
    })
    const group = expectSuccessEnvelope(created, 201).data as { id: string }

    const emailA = `member-a-${Date.now()}@test.auctra.local`
    const emailB = `member-b-${Date.now()}@test.auctra.local`
    const userA = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email: emailA,
        displayName: 'Member A',
        password: 'TestPass123!'
      }
    })
    const userB = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email: emailB,
        displayName: 'Member B',
        password: 'TestPass123!'
      }
    })
    const userAId = (expectSuccessEnvelope(userA, 201).data as { id: string })
      .id
    const userBId = (expectSuccessEnvelope(userB, 201).data as { id: string })
      .id

    const emptyList = await app.inject({
      method: 'GET',
      url: `/api/v1/groups/${group.id}/members`,
      headers: adminAuth
    })
    const emptyBody = expectSuccessEnvelope(emptyList, 200).data as {
      items: unknown[]
    }
    expect(emptyBody.items).toEqual([])

    const bulkAdd = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/members`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { userIds: [userAId, userBId] }
    })
    const bulkBody = expectSuccessEnvelope(bulkAdd, 201).data as {
      added: { userId: string; email: string; displayName: string }[]
      skippedUserIds: string[]
    }
    expect(bulkBody.added).toHaveLength(2)
    expect(bulkBody.added.map((m) => m.userId).sort()).toEqual(
      [userAId, userBId].sort()
    )
    expect(bulkBody.skippedUserIds).toEqual([])

    const bulkAgain = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/members`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { userIds: [userAId] }
    })
    const skippedBody = expectSuccessEnvelope(bulkAgain, 201).data as {
      added: unknown[]
      skippedUserIds: string[]
    }
    expect(skippedBody.added).toEqual([])
    expect(skippedBody.skippedUserIds).toEqual([userAId])

    const listed = await app.inject({
      method: 'GET',
      url: `/api/v1/groups/${group.id}/members`,
      headers: adminAuth
    })
    const listBody = expectSuccessEnvelope(listed, 200).data as {
      items: { email: string }[]
    }
    expect(listBody.items).toHaveLength(2)
    expect(listBody.items.map((m) => m.email).sort()).toEqual(
      [emailA, emailB].sort()
    )

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${userAId}/groups/${group.id}`,
      headers: adminAuth
    })
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${userBId}/groups/${group.id}`,
      headers: adminAuth
    })
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/groups/${group.id}`,
      headers: adminAuth
    })
  })

  it('returns 404 when bulk assigning unknown users', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/groups',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { name: uniqueName('Missing Users Group') }
    })
    const group = expectSuccessEnvelope(created, 201).data as { id: string }

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/members`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        userIds: ['00000000-0000-4000-8000-000000000099']
      }
    })
    expectErrorEnvelope(response, 404, 'USER_NOT_FOUND')

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/groups/${group.id}`,
      headers: adminAuth
    })
  })

  it('blocks bulk assigning customer users to a group', async () => {
    const createdGroup = await app.inject({
      method: 'POST',
      url: '/api/v1/groups',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { name: uniqueName('Customer Bulk Test') }
    })
    const group = expectSuccessEnvelope(createdGroup, 201).data as {
      id: string
    }

    const createdCustomer = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email: `cust-${Date.now()}@example.com`,
        displayName: 'Customer In Bulk',
        password: 'TestPass123!',
        userType: 'CUSTOMER'
      }
    })
    const customer = expectSuccessEnvelope(createdCustomer, 201).data as {
      id: string
    }

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/members`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { userIds: [customer.id] }
    })
    expectErrorEnvelope(response, 400, 'CUSTOMER_GROUP_ASSIGNMENT_FORBIDDEN')

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/groups/${group.id}`,
      headers: adminAuth
    })
  })

  it('manages group permissions using permission enums / codes', async () => {
    // 1. Create a custom group
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/groups',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { name: uniqueName('Enum Permissions Group') }
    })
    const group = expectSuccessEnvelope(created, 201).data as {
      id: string
      version: number
    }

    // 2. Add a single permission using permissionCode enum
    const addSingle = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { permissionCode: Permission.PropertyPublish }
    })
    const withSingle = expectSuccessEnvelope(addSingle, 200).data as {
      permissionCodes: string[]
      version: number
    }
    expect(withSingle.permissionCodes).toEqual(['property:publish'])

    // 3. Bulk-add permissions using permissionCodes enum array
    const addBulk = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        permissionCodes: [
          Permission.LeadRead,
          Permission.LeadUpdate,
          Permission.PropertyPublish // already added, should be skipped
        ]
      }
    })
    const bulkBody = expectSuccessEnvelope(addBulk, 200).data as {
      added: string[]
      skippedPermissionCodes?: string[]
      group: { permissionCodes: string[]; version: number }
    }
    expect(bulkBody.skippedPermissionCodes).toEqual(['property:publish'])
    expect(bulkBody.group.permissionCodes.sort()).toEqual(
      ['lead:read', 'lead:update', 'property:publish'].sort()
    )

    // 4. Replace permissions using permissionCodes enum array
    const replaced = await app.inject({
      method: 'PUT',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        version: bulkBody.group.version,
        permissionCodes: [
          Permission.CandidateReview,
          Permission.CandidateApprove
        ]
      }
    })
    const replacedGroup = expectSuccessEnvelope(replaced, 200).data as {
      permissionCodes: string[]
      version: number
    }
    expect(replacedGroup.permissionCodes.sort()).toEqual(
      ['candidate:review', 'candidate:approve'].sort()
    )

    // 5. Remove permission using permissionCode enum
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { permissionCode: Permission.CandidateReview }
    })
    const afterRemoval = expectSuccessEnvelope(removed, 200).data as {
      permissionCodes: string[]
    }
    expect(afterRemoval.permissionCodes).toEqual(['candidate:approve'])

    // 6. Rejects invalid permission code enum
    const invalid = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { permissionCode: 'non_existent:permission' }
    })
    expectErrorEnvelope(invalid, 400, 'INVALID_REQUEST_BODY')

    // Clean up
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/groups/${group.id}`,
      headers: adminAuth
    })
  })

  it('records accurate audit snapshots for concurrent permission edits', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/groups',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { name: uniqueName('Concurrent Perms') }
    })
    const group = expectSuccessEnvelope(created, 201).data as { id: string }
    const codes = [
      Permission.CandidateReview,
      Permission.CandidateApprove,
      Permission.LeadRead
    ]

    const responses = await Promise.all(
      codes.map((permissionCode) =>
        app.inject({
          method: 'POST',
          url: `/api/v1/groups/${group.id}/permissions`,
          headers: { 'content-type': 'application/json', ...adminAuth },
          payload: { permissionCode }
        })
      )
    )
    responses.forEach((response) => expectSuccessEnvelope(response, 200))

    const audit = await app.prisma.auditEvent.findMany({
      where: {
        targetType: 'user_group',
        targetId: group.id,
        action: 'GROUP_PERMISSIONS_CHANGED'
      },
      orderBy: { createdAt: 'asc' }
    })
    const snapshots = audit.map((event) => ({
      before: (event.beforeData as { permissionCodes: string[] })
        .permissionCodes,
      after: (event.afterData as { permissionCodes: string[] }).permissionCodes
    }))
    expect(snapshots.map((s) => s.before.length).sort()).toEqual([0, 1, 2])
    const chain = [...snapshots].sort(
      (a, b) => a.before.length - b.before.length
    )
    for (let i = 1; i < chain.length; i++) {
      expect(chain[i].before).toEqual(chain[i - 1].after)
    }
    expect(chain[chain.length - 1].after).toEqual([...codes].sort())

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/groups/${group.id}`,
      headers: adminAuth
    })
  })
})
