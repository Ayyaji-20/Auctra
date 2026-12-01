import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { loginAsAdminHeader, SUPER_ADMIN_EMAIL } from '../helpers/authSession'
import { loginAsGroup } from '../helpers/rbac'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'

describe('GET /api/v1/auth/me', () => {
  let app!: TestApp

  beforeAll(async () => {
    app = await buildTestApp()
  })

  afterAll(async () => {
    await app.close()
  })

  it('returns admin profile with access:manage', async () => {
    const auth = await loginAsAdminHeader(app)
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: auth
    })
    const profile = expectSuccessEnvelope(response, 200).data as {
      email: string
      groupCodes: string[]
      groups: Array<{ id: string; code: string; name: string }>
      permissions: string[]
    }
    expect(profile.email).toBe(SUPER_ADMIN_EMAIL)
    expect(profile.groupCodes).toContain('SUPER_ADMIN')
    expect(profile.groups.some((group) => group.code === 'SUPER_ADMIN')).toBe(
      true
    )
    expect(
      profile.groups.find((group) => group.code === 'SUPER_ADMIN')?.id
    ).toEqual(expect.any(String))
    expect(profile.permissions).toContain('access:manage')
  })

  it('returns property-ops permissions', async () => {
    const auth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: auth
    })
    const profile = expectSuccessEnvelope(response, 200).data as {
      groupCodes: string[]
      permissions: string[]
    }
    expect(profile.groupCodes).toContain('PROPERTY_OPERATIONS')
    expect(profile.permissions).toContain('candidate:review')
    expect(profile.permissions).not.toContain('property:publish')
  })

  it('returns 401 without bearer token', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me'
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('updates displayName with PATCH /api/v1/auth/me', async () => {
    const auth = await loginAsAdminHeader(app)
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/me',
      headers: auth,
      payload: { displayName: 'Arjun Updated' }
    })
    const profile = expectSuccessEnvelope(response, 200).data as {
      displayName: string
    }
    expect(profile.displayName).toBe('Arjun Updated')
  })

  it('rejects empty displayName with 400 on PATCH /api/v1/auth/me', async () => {
    const auth = await loginAsAdminHeader(app)
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/me',
      headers: auth,
      payload: { displayName: '' }
    })
    expectErrorEnvelope(response, 400, 'INVALID_REQUEST_BODY')
  })
})
