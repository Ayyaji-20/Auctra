import { afterAll, afterEach, beforeAll, describe, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import {
  loginAsAdminHeader,
  loginUser,
  accessAuthHeader,
  TEST_ADMIN_PASSWORD
} from '../helpers/authSession'
import {
  cleanupTestUsersByEmailSuffix,
  testEmail
} from '../helpers/testDatabase'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { getGroupIdByCode } from '../helpers/rbac'

const PUBLISH_PROPERTY_ID = '00000000-0000-4000-8000-000000000001'
const publicationUrl = `/api/v1/operations/properties/${PUBLISH_PROPERTY_ID}/publication`

describe('access membership effect', () => {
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

  it('grants publish permission immediately after API assignment', async () => {
    const email = testEmail('publisher')
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Publisher User',
        password: TEST_ADMIN_PASSWORD
      }
    })
    const user = expectSuccessEnvelope(created, 201).data as { id: string }

    const denied = await app.inject({
      method: 'POST',
      url: publicationUrl,
      headers: {
        'content-type': 'application/json',
        ...accessAuthHeader(
          (await loginUser(app, email, TEST_ADMIN_PASSWORD)).accessToken
        )
      },
      payload: { action: 'PUBLISH', version: 1 }
    })
    expectErrorEnvelope(denied, 403, 'FORBIDDEN')

    await app.inject({
      method: 'POST',
      url: `/api/v1/users/${user.id}/groups`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        groupId: await getGroupIdByCode(app.prisma, 'PROPERTY_PUBLISHER')
      }
    })

    const allowed = await app.inject({
      method: 'POST',
      url: publicationUrl,
      headers: {
        'content-type': 'application/json',
        ...accessAuthHeader(
          (await loginUser(app, email, TEST_ADMIN_PASSWORD)).accessToken
        )
      },
      payload: { action: 'PUBLISH', version: 1 }
    })
    expectErrorEnvelope(allowed, 404, 'PROPERTY_NOT_FOUND')

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${user.id}/groups/${await getGroupIdByCode(app.prisma, 'PROPERTY_PUBLISHER')}`,
      headers: adminAuth
    })

    const deniedAgain = await app.inject({
      method: 'POST',
      url: publicationUrl,
      headers: {
        ...accessAuthHeader(
          (await loginUser(app, email, TEST_ADMIN_PASSWORD)).accessToken
        )
      }
    })
    expectErrorEnvelope(deniedAgain, 403, 'FORBIDDEN')
  })
})
