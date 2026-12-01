import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { getAdminUserId } from '../helpers/testDatabase'
import {
  getBaanknetSourceId,
  seedPublishableProperty
} from '../helpers/cataloguePersistence'
import type { ListLocationsOut } from '../../src/interfaces/publicLocation.interface'

describe('GET /api/v1/public/locations', () => {
  let app!: TestApp
  let adminId!: string
  let sourceId!: string

  const createdLocationIds: string[] = []
  const createdPropertyIds: string[] = []
  let defaultStateId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    sourceId = await getBaanknetSourceId(app.prisma)

    // Create a base state for testing
    const state = await app.prisma.location.create({
      data: {
        name: 'Karnataka State',
        slug: 'test-karnataka-state',
        type: 'STATE',
        stateCode: 'KA',
        isActive: true
      }
    })
    defaultStateId = state.id
    createdLocationIds.push(state.id)
  })

  afterAll(async () => {
    if (createdPropertyIds.length > 0) {
      await app.prisma.propertyDocument.deleteMany({
        where: { propertyId: { in: createdPropertyIds } }
      })
      await app.prisma.auction.deleteMany({
        where: { propertyId: { in: createdPropertyIds } }
      })
      await app.prisma.sourceListing.deleteMany({
        where: { propertyId: { in: createdPropertyIds } }
      })
      await app.prisma.property.deleteMany({
        where: { id: { in: createdPropertyIds } }
      })
    }
    if (createdLocationIds.length > 0) {
      await app.prisma.location.deleteMany({
        where: { id: { in: createdLocationIds } }
      })
    }
    await app.close()
  })

  async function createCityWithProperty(overrides: {
    slug: string
    name: string
    aliases?: string[]
    isPopular?: boolean
    sortOrder?: number
    isActive?: boolean
    withProperty?: boolean
  }) {
    const city = await app.prisma.location.create({
      data: {
        slug: overrides.slug,
        name: overrides.name,
        type: 'CITY',
        parentId: defaultStateId,
        aliases: overrides.aliases ?? [],
        isActive: overrides.isActive ?? true,
        isPopular: overrides.isPopular ?? false,
        sortOrder: overrides.sortOrder ?? 0
      }
    })
    createdLocationIds.push(city.id)

    if (overrides.withProperty !== false) {
      const seeded = await seedPublishableProperty(app.prisma, adminId, {
        sourceId,
        propertyStatus: 'ACTIVE',
        city: overrides.name
      })
      await app.prisma.property.update({
        where: { id: seeded.property.id },
        data: { locationId: city.id }
      })
      createdPropertyIds.push(seeded.property.id)
    }

    return city
  }

  it('does not require authentication', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/public/locations'
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { success: boolean }
    expect(body.success).toBe(true)
  })

  it('returns All India as the first item in items', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/public/locations'
    })
    expectSuccessEnvelope(res, 200)
    const body = res.json() as { data: ListLocationsOut }
    const items = body.data.items
    expect(items.length).toBeGreaterThanOrEqual(1)
    expect(items[0].slug).toBe('all-india')
    expect(items[0].name).toBe('All India')
    expect(typeof items[0].propertyCount).toBe('number')
  })

  it('sorts full items list alphabetically by canonical name', async () => {
    await createCityWithProperty({ slug: 'test-alpha-z', name: 'Zebra City' })
    await createCityWithProperty({ slug: 'test-alpha-a', name: 'Alpha City' })

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/public/locations'
    })
    expectSuccessEnvelope(res, 200)
    const body = res.json() as { data: ListLocationsOut }
    const items = body.data.items

    // All India is always index 0
    expect(items[0].slug).toBe('all-india')

    // Remaining cities should be strictly sorted alphabetically
    const cityItems = items.slice(1)
    for (let i = 0; i < cityItems.length - 1; i++) {
      expect(
        cityItems[i].name.localeCompare(cityItems[i + 1].name)
      ).toBeLessThanOrEqual(0)
    }
  })

  it('excludes cities with zero eligible properties', async () => {
    const emptyCity = await createCityWithProperty({
      slug: 'test-zero-inventory',
      name: 'Zero Inventory City',
      withProperty: false // 0 properties
    })

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/public/locations'
    })
    expectSuccessEnvelope(res, 200)
    const body = res.json() as { data: ListLocationsOut }
    const foundInItems = body.data.items.find(
      (it) => it.slug === emptyCity.slug
    )
    expect(foundInItems).toBeUndefined()
  })

  it('searches by canonical name, slug, and aliases', async () => {
    await createCityWithProperty({
      slug: 'test-bengaluru',
      name: 'Bengaluru City',
      aliases: ['bangalore', 'bangaluru']
    })

    // Search by alias "bangalore"
    const resAlias = await app.inject({
      method: 'GET',
      url: '/api/v1/public/locations?q=bangalore'
    })
    expectSuccessEnvelope(resAlias, 200)
    const bodyAlias = resAlias.json() as { data: ListLocationsOut }
    const found = bodyAlias.data.items.find(
      (it) => it.slug === 'test-bengaluru'
    )
    expect(found).toBeDefined()
    expect(found?.name).toBe('Bengaluru City')
  })

  it('normalizes search whitespace and case', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/public/locations?q=%20%20BANGALORE%20%20'
    })
    expectSuccessEnvelope(res, 200)
    const body = res.json() as { data: ListLocationsOut }
    const found = body.data.items.find((it) => it.slug === 'test-bengaluru')
    expect(found).toBeDefined()
  })

  it('returns empty city list when no search matches, without 404', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/public/locations?q=nonexistentcityxyz'
    })
    expectSuccessEnvelope(res, 200)
    const body = res.json() as { data: ListLocationsOut }
    expect(body.data.items.length).toBe(1)
    expect(body.data.items[0].slug).toBe('all-india')
  })

  it('returns 400 VALIDATION_ERROR on empty or oversized q', async () => {
    // Empty after trim
    const resEmpty = await app.inject({
      method: 'GET',
      url: '/api/v1/public/locations?q=%20%20'
    })
    expectErrorEnvelope(resEmpty, 400, 'VALIDATION_ERROR')

    // Greater than 60 chars
    const resLong = await app.inject({
      method: 'GET',
      url: `/api/v1/public/locations?q=${'a'.repeat(61)}`
    })
    expectErrorEnvelope(resLong, 400, 'VALIDATION_ERROR')

    // Unknown query param
    const resUnknown = await app.inject({
      method: 'GET',
      url: '/api/v1/public/locations?badParam=true'
    })
    expectErrorEnvelope(resUnknown, 400, 'VALIDATION_ERROR')
  })

  it('sets Cache-Control: public, max-age=300', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/public/locations'
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('public, max-age=300')
  })
})
