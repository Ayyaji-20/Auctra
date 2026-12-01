import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { loginAsAdminHeader } from '../helpers/authSession'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { allPermissionCodes } from '../../src/modules/access/permissions'

describe('GET /api/v1/permissions', () => {
  let app!: TestApp
  let adminAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminAuth = await loginAsAdminHeader(app)
  })

  afterAll(async () => {
    await app.close()
  })

  it('lists catalog permissions from the TypeScript enum', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/permissions',
      headers: adminAuth
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as { items: { code: string }[] }
    expect(data.items.map((p) => p.code)).toEqual([...allPermissionCodes()])
  })

  it('gets a catalog permission by id', async () => {
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/permissions',
      headers: adminAuth
    })
    const permissions = expectSuccessEnvelope(list, 200).data as {
      items: { id: string; code: string }[]
    }
    const accessManage = permissions.items.find(
      (p) => p.code === 'access:manage'
    )
    expect(accessManage).toBeDefined()

    const fetched = await app.inject({
      method: 'GET',
      url: `/api/v1/permissions/${accessManage!.id}`,
      headers: adminAuth
    })
    const body = expectSuccessEnvelope(fetched, 200).data as { code: string }
    expect(body.code).toBe('access:manage')
  })

  it('returns 404 for POST (catalog is defined in code only)', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/permissions',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { code: 'custom:perm', description: 'Custom permission' }
    })
    expect(response.statusCode).toBe(404)
  })

  it('returns 403 for property-ops', async () => {
    const { loginAsGroup } = await import('../helpers/rbac')
    const opsAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/permissions',
      headers: opsAuth
    })
    expectErrorEnvelope(response, 403, 'FORBIDDEN')
  })
})
