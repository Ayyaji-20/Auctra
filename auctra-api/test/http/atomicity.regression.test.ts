import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import {
  createUserWithPassword,
  loginAsAdmin,
  loginAsAdminHeader,
  TEST_ADMIN_PASSWORD
} from '../helpers/authSession'
import {
  cleanupTestUsersByEmailSuffix,
  testEmail
} from '../helpers/testDatabase'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { getGroupIdByCode, getPermissionIdByCode } from '../helpers/rbac'
import { Permission } from '../../src/modules/access/permissions'
import { hashRefreshToken } from '../../src/modules/auth/session.service'
import { resetAuthRateLimits } from '../../src/lib/rateLimit'
import { lastPasswordResetEmail, sentEmails } from '../helpers/sentEmails'

function passwordResetToken(app: TestApp): string {
  const resetUrl = lastPasswordResetEmail(app)?.resetUrl
  const token = resetUrl && new URL(resetUrl).searchParams.get('token')
  if (!token) throw new Error('Password reset token was not captured')
  return token
}

describe('repository-wide atomicity regressions', () => {
  let app!: TestApp

  beforeAll(async () => {
    app = await buildTestApp()
    await resetAuthRateLimits(app.prisma)
  })

  afterEach(async () => {
    sentEmails(app).clear()
    await resetAuthRateLimits(app.prisma)
    await cleanupTestUsersByEmailSuffix(app.prisma)
  })

  afterAll(async () => {
    await app.close()
  })

  it('consumes a refresh token at most once under concurrent rotation', async () => {
    const tokens = await loginAsAdmin(app)
    const parent = await app.prisma.humanSession.findUniqueOrThrow({
      where: { refreshTokenHash: hashRefreshToken(tokens.refreshToken) }
    })
    const request = () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { 'content-type': 'application/json' },
        payload: { refreshToken: tokens.refreshToken }
      })

    const responses = await Promise.all([request(), request()])
    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 401
    ])

    const rotations = await app.prisma.humanSession.count({
      where: { rotatedFromId: parent.id }
    })
    expect(rotations).toBe(1)
  })

  it('consumes a password reset token at most once concurrently', async () => {
    const email = testEmail('concurrent-reset')
    const user = await createUserWithPassword(app.prisma, {
      email,
      displayName: 'Concurrent Reset'
    })

    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/forgot-password',
      headers: { 'content-type': 'application/json' },
      payload: { email }
    })
    const token = passwordResetToken(app)
    const reset = (password: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/auth/reset-password',
        headers: { 'content-type': 'application/json' },
        payload: { token, password, confirmPassword: password }
      })

    const responses = await Promise.all([
      reset('ConcurrentResetA123!'),
      reset('ConcurrentResetB123!')
    ])
    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 401
    ])

    const stored = await app.prisma.passwordResetToken.findFirstOrThrow({
      where: { userId: user.id }
    })
    expect(stored.usedAt).not.toBeNull()
  })

  it('does not create a user when any requested group is invalid', async () => {
    const adminAuth = await loginAsAdminHeader(app)
    const email = testEmail('invalid-group-atomicity')
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Must Roll Back',
        password: TEST_ADMIN_PASSWORD,
        groupIds: [
          await getGroupIdByCode(app.prisma, 'PROPERTY_OPERATIONS'),
          '00000000-0000-4000-8000-000000000099'
        ]
      }
    })

    expectErrorEnvelope(response, 404, 'GROUP_NOT_FOUND')
    expect(await app.prisma.user.count({ where: { email } })).toBe(0)
  })

  it('allows only one permission replacement for a group version', async () => {
    const adminAuth = await loginAsAdminHeader(app)
    const createdResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/groups',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        name: `Permission Version Race ${crypto.randomUUID().slice(0, 8)}`
      }
    })
    const created = expectSuccessEnvelope(createdResponse, 201).data as {
      id: string
      version: number
    }

    const replace = async (permissionCode: Permission) =>
      app.inject({
        method: 'PUT',
        url: `/api/v1/groups/${created.id}/permissions`,
        headers: { 'content-type': 'application/json', ...adminAuth },
        payload: {
          version: created.version,
          permissionCodes: [permissionCode]
        }
      })
    const responses = await Promise.all([
      replace(Permission.LeadRead),
      replace(Permission.CandidateReview)
    ])

    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 409
    ])
    const rejected = responses.find((response) => response.statusCode === 409)!
    expectErrorEnvelope(rejected, 409, 'VERSION_CONFLICT')

    const stored = await app.prisma.userGroup.findUniqueOrThrow({
      where: { id: created.id },
      include: {
        permissions: { include: { permission: { select: { code: true } } } }
      }
    })
    expect(stored.version).toBe(created.version + 1)
    const storedCodes = stored.permissions
      .map((entry) => entry.permission.code)
      .sort()
    expect([['candidate:review'], ['lead:read']]).toContainEqual(storedCodes)

    await app.prisma.userGroupPermission.deleteMany({
      where: { groupId: created.id }
    })
    await app.prisma.userGroup.delete({ where: { id: created.id } })
  })
})
