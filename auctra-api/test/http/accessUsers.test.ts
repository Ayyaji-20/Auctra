import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import {
  loginAsAdminHeader,
  loginHeaders,
  SUPER_ADMIN_EMAIL,
  TEST_ADMIN_PASSWORD
} from '../helpers/authSession'
import {
  cleanupTestUsersByEmailSuffix,
  testEmail
} from '../helpers/testDatabase'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { getGroupIdByCode } from '../helpers/rbac'

describe('users access management', () => {
  let app!: TestApp
  let adminAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminAuth = await loginAsAdminHeader(app)
  })

  afterEach(async () => {
    await cleanupTestUsersByEmailSuffix(app.prisma)
  })

  afterAll(async () => {
    await app.close()
  })

  it('creates a user with password and groups', async () => {
    const email = testEmail('access-create')
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Access User',
        password: TEST_ADMIN_PASSWORD,
        groupIds: [await getGroupIdByCode(app.prisma, 'PROPERTY_OPERATIONS')]
      }
    })
    const user = expectSuccessEnvelope(response, 201).data as {
      userType: string
      isEmailVerified: boolean
      groupCodes: string[]
      effectivePermissions: string[]
    }
    expect(user.userType).toBe('ADMIN')
    expect(user.isEmailVerified).toBe(true)
    expect(user.groupCodes).toContain('PROPERTY_OPERATIONS')
    expect(user.effectivePermissions).toContain('candidate:review')

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: { email, password: TEST_ADMIN_PASSWORD }
    })
    expectSuccessEnvelope(login, 200)
  })

  it('assigns and revokes group membership via API', async () => {
    const email = testEmail('access-member')
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Member User',
        password: TEST_ADMIN_PASSWORD
      }
    })
    const user = expectSuccessEnvelope(created, 201).data as { id: string }

    const assigned = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${user.id}/groups`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        groupId: await getGroupIdByCode(app.prisma, 'LEAD_OPERATIONS')
      }
    })
    const access = expectSuccessEnvelope(assigned, 200).data as {
      groupCodes: string[]
      effectivePermissions: string[]
    }
    expect(access.groupCodes).toContain('LEAD_OPERATIONS')
    expect(access.effectivePermissions).toContain('lead:read')

    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/users/${user.id}`,
      headers: adminAuth
    })
    const detailBody = expectSuccessEnvelope(detail, 200).data as {
      effectivePermissions: string[]
    }
    expect(detailBody.effectivePermissions).toContain('lead:read')

    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${user.id}/groups/${await getGroupIdByCode(app.prisma, 'LEAD_OPERATIONS')}`,
      headers: adminAuth
    })
    const afterRevoke = expectSuccessEnvelope(revoked, 200).data as {
      groupCodes: string[]
    }
    expect(afterRevoke.groupCodes).not.toContain('LEAD_OPERATIONS')

    const audit = await app.prisma.auditEvent.findMany({
      where: { targetType: 'user', targetId: user.id }
    })
    expect(audit.map((event) => event.action).sort()).toEqual([
      'GROUP_MEMBER_ADDED',
      'GROUP_MEMBER_REMOVED',
      'USER_CREATED'
    ])
    const createdEvent = audit.find((event) => event.action === 'USER_CREATED')
    expect(createdEvent?.afterData).toMatchObject({ email, userType: 'ADMIN' })
    expect(JSON.stringify(createdEvent?.afterData)).not.toContain(
      TEST_ADMIN_PASSWORD
    )
    expect(
      audit.find((event) => event.action === 'GROUP_MEMBER_ADDED')?.afterData
    ).toMatchObject({ groupCode: 'LEAD_OPERATIONS' })
  })

  it('disables a user and blocks login', async () => {
    const email = testEmail('access-disable')
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Disabled User',
        password: TEST_ADMIN_PASSWORD
      }
    })
    const user = expectSuccessEnvelope(created, 201).data as {
      id: string
      version: number
    }

    const disabled = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${user.id}/disable`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { version: user.version }
    })
    expectSuccessEnvelope(disabled, 200)

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: { email, password: TEST_ADMIN_PASSWORD }
    })
    expectErrorEnvelope(login, 401, 'AUTHENTICATION_REQUIRED')

    const disabledEvent = await app.prisma.auditEvent.findFirstOrThrow({
      where: { targetId: user.id, action: 'USER_DISABLED' }
    })
    expect(disabledEvent.beforeData).toEqual({ status: 'ACTIVE' })
    expect(disabledEvent.afterData).toEqual({ status: 'DISABLED' })
  })

  it('created user can log in with the password from create', async () => {
    const email = testEmail('access-login')
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Login User',
        password: TEST_ADMIN_PASSWORD
      }
    })
    expectSuccessEnvelope(created, 201)

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: { email, password: TEST_ADMIN_PASSWORD }
    })
    expectSuccessEnvelope(login, 200)
  })

  it('updates user display name and email', async () => {
    const email = testEmail('access-patch')
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Before Patch',
        password: TEST_ADMIN_PASSWORD
      }
    })
    const user = expectSuccessEnvelope(created, 201).data as {
      id: string
      version: number
    }
    const newEmail = testEmail('access-patched')

    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${user.id}`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        displayName: 'After Patch',
        email: newEmail,
        version: user.version
      }
    })
    const body = expectSuccessEnvelope(patched, 200).data as {
      displayName: string
      email: string
    }
    expect(body).toMatchObject({
      displayName: 'After Patch',
      email: newEmail
    })
  })

  it('blocks disabling the last active SUPER_ADMIN user', async () => {
    const admin = await app.prisma.user.findUnique({
      where: { email: SUPER_ADMIN_EMAIL }
    })
    expect(admin).toBeTruthy()

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${admin!.id}/disable`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { version: admin!.version }
    })
    expectErrorEnvelope(response, 403, 'USER_PROTECTED')
  })

  it('blocks creating a CUSTOMER user with initial groupIds', async () => {
    const email = testEmail('customer-create-with-groups')
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Customer In Group',
        password: TEST_ADMIN_PASSWORD,
        userType: 'CUSTOMER',
        groupIds: [await getGroupIdByCode(app.prisma, 'PROPERTY_OPERATIONS')]
      }
    })
    expectErrorEnvelope(response, 400, 'CUSTOMER_GROUP_ASSIGNMENT_FORBIDDEN')
  })

  it('blocks assigning an existing CUSTOMER user to an access group', async () => {
    const email = testEmail('customer-assign-group')
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Customer User',
        password: TEST_ADMIN_PASSWORD,
        userType: 'CUSTOMER'
      }
    })
    const user = expectSuccessEnvelope(created, 201).data as { id: string }

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${user.id}/groups`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        groupId: await getGroupIdByCode(app.prisma, 'LEAD_OPERATIONS')
      }
    })
    expectErrorEnvelope(response, 400, 'CUSTOMER_GROUP_ASSIGNMENT_FORBIDDEN')
  })

  it('blocks changing userType to CUSTOMER if user has active group memberships', async () => {
    const email = testEmail('admin-to-customer')
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Admin User',
        password: TEST_ADMIN_PASSWORD,
        userType: 'ADMIN',
        groupIds: [await getGroupIdByCode(app.prisma, 'LEAD_OPERATIONS')]
      }
    })
    const user = expectSuccessEnvelope(created, 201).data as {
      id: string
      version: number
    }

    const downgradeAttempt = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${user.id}`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        userType: 'CUSTOMER',
        version: user.version
      }
    })
    expectErrorEnvelope(
      downgradeAttempt,
      400,
      'CUSTOMER_CANNOT_HAVE_GROUP_MEMBERSHIPS'
    )

    // Remove group membership first
    const groupId = await getGroupIdByCode(app.prisma, 'LEAD_OPERATIONS')
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${user.id}/groups/${groupId}`,
      headers: adminAuth
    })

    // Now re-fetch version and downgrade should succeed
    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/users/${user.id}`,
      headers: adminAuth
    })
    const currentVersion = (
      expectSuccessEnvelope(detail, 200).data as { version: number }
    ).version

    const downgradeSuccess = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${user.id}`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        userType: 'CUSTOMER',
        version: currentVersion
      }
    })
    const updated = expectSuccessEnvelope(downgradeSuccess, 200).data as {
      userType: string
    }
    expect(updated.userType).toBe('CUSTOMER')
  })
})
