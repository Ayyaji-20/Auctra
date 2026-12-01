import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  computePropertyFingerprint,
  findPossiblePropertyMatches
} from '../../src/modules/catalogue/propertyFingerprint.service'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { createTestProperty } from '../helpers/cataloguePersistence'
import { getAdminUserId } from '../helpers/testDatabase'

describe('findPossiblePropertyMatches', () => {
  let app!: TestApp
  let adminId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
  })

  afterAll(async () => {
    await app.close()
  })

  async function property(
    city: string,
    addressLine: string,
    propertyTypeCode = 'RESIDENTIAL'
  ) {
    return createTestProperty(app.prisma, adminId, {
      status: 'ACTIVE',
      propertyTypeCode,
      addressLine,
      city,
      stateCode: 'Karnataka',
      postalCode: null,
      propertyFingerprint: computePropertyFingerprint({
        address: { line1: addressLine, city, state: 'Karnataka' }
      })
    })
  }

  it('finds the exact address even when the type differs and 50 newer rows share the city', async () => {
    const city = `Hintpur ${randomUUID().slice(0, 8)}`
    const target = await property(city, 'Plot 77, Lake View Road', 'COMMERCIAL')
    for (let index = 0; index < 55; index++) {
      await property(city, `Unrelated ${index} Hill Street`)
    }

    const matches = await findPossiblePropertyMatches(app.prisma, {
      propertyType: 'RESIDENTIAL',
      address: { line1: 'Plot No. 77, Lake View Rd', city, state: 'KA' }
    })

    expect(matches[0]).toMatchObject({
      propertyId: target.id,
      matchType: 'FINGERPRINT_EXACT',
      kind: 'PROPERTY'
    })
  })
})
