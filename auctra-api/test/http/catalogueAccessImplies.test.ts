import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope } from '../helpers/envelope'
import { loginAsCreatedGroupMember, loginAsGroup } from '../helpers/rbac'

describe('catalogue access requires catalogue:read', () => {
  let app!: TestApp
  let bankAuth!: Record<string, string>
  let publisherAuth!: Record<string, string>
  let opsAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    bankAuth = (await loginAsCreatedGroupMember(app, 'BANK')).headers
    publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
    opsAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
  })

  afterAll(async () => {
    await app.close()
  })

  it('denies catalogue lists for approvers without catalogue:read', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/properties/workflow?limit=1',
      headers: bankAuth
    })
    expectErrorEnvelope(response, 403, 'FORBIDDEN')
  })

  it('lets publishers list properties but not auctions', async () => {
    const properties = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/properties/workflow?limit=1',
      headers: publisherAuth
    })
    expect([401, 403]).not.toContain(properties.statusCode)
    const auctions = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/auctions/workflow?limit=1',
      headers: publisherAuth
    })
    expectErrorEnvelope(auctions, 403, 'FORBIDDEN')
  })

  it('no longer serves the retired operations_catalogue lists', async () => {
    for (const url of [
      '/api/v1/operations/properties?limit=1',
      '/api/v1/operations/auctions?limit=1'
    ]) {
      const response = await app.inject({
        method: 'GET',
        url,
        headers: opsAuth
      })
      expect(response.statusCode).toBe(404)
    }
  })

  it('denies catalogue summary for approvers without catalogue:read', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/properties/summary',
      headers: bankAuth
    })
    expectErrorEnvelope(response, 403, 'FORBIDDEN')
  })

  it('lets publishers through the catalogue summary guard', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/properties/summary',
      headers: publisherAuth
    })
    expect([401, 403]).not.toContain(response.statusCode)
  })

  it('denies catalogue lists for review-only stewards', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/properties/workflow?limit=1',
      headers: opsAuth
    })
    expectErrorEnvelope(response, 403, 'FORBIDDEN')
  })
})
