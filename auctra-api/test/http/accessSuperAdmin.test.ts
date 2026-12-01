import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { loginAsAdminHeader } from '../helpers/authSession'
import { expectSuccessEnvelope } from '../helpers/envelope'
import { Permission } from '../../src/modules/access/permissions'

describe('super admin RBAC capabilities', () => {
  let app!: TestApp
  let adminAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminAuth = await loginAsAdminHeader(app)
  })

  afterAll(async () => {
    await app.close()
  })

  it('allows super admin to create a group', async () => {
    const name = `Test Group ${randomUUID().slice(0, 8)}`
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/groups',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { name }
    })
    const group = expectSuccessEnvelope(created, 201).data as {
      id: string
      name: string
    }
    expect(group.name).toBe(name)

    const withPerm = await app.inject({
      method: 'POST',
      url: `/api/v1/groups/${group.id}/permissions`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { permissionCode: Permission.LeadRead }
    })
    const assigned = expectSuccessEnvelope(withPerm, 200).data as {
      permissionCodes: string[]
    }
    expect(assigned.permissionCodes).toContain('lead:read')
  })

  it('allows super admin to patch a group', async () => {
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/groups',
      headers: adminAuth
    })
    const groups = expectSuccessEnvelope(list, 200).data as {
      items: { id: string; code: string; version: number }[]
    }
    const target = groups.items.find((g) => g.code === 'LEAD_OPERATIONS')
    expect(target).toBeDefined()

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/groups/${target!.id}`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        name: 'Lead Operations',
        version: target!.version
      }
    })
    expectSuccessEnvelope(response, 200)
  })
})
