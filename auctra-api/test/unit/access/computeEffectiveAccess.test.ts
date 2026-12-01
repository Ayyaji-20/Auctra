import { describe, expect, it } from 'vitest'
import { computeEffectiveAccess } from '../../../src/modules/access/membership.service'
import { allPermissionCodes } from '../../../src/modules/access/permissions'

describe('computeEffectiveAccess', () => {
  it('returns the full catalog for an active SUPER_ADMIN membership', () => {
    const access = computeEffectiveAccess([
      {
        group: {
          code: 'SUPER_ADMIN',
          status: 'ACTIVE',
          permissions: []
        }
      }
    ])

    expect(access.groupCodes).toEqual(['SUPER_ADMIN'])
    expect(access.effectivePermissions).toEqual(
      [...allPermissionCodes()].sort()
    )
  })

  it('unions assigned codes when the user is not a super admin', () => {
    const access = computeEffectiveAccess([
      {
        group: {
          code: 'PROPERTY_OPERATIONS',
          status: 'ACTIVE',
          permissions: [{ permission: { code: 'candidate:review' } }]
        }
      }
    ])

    expect(access.effectivePermissions).toEqual(['candidate:review'])
  })

  it('does not imply catalogue:read from candidate:approve', () => {
    const access = computeEffectiveAccess([
      {
        group: {
          code: 'BANK',
          status: 'ACTIVE',
          permissions: [{ permission: { code: 'candidate:approve' } }]
        }
      }
    ])

    expect(access.effectivePermissions).toEqual(['candidate:approve'])
  })

  it('does not imply catalogue:read from property:publish', () => {
    const access = computeEffectiveAccess([
      {
        group: {
          code: 'PROPERTY_PUBLISHER',
          status: 'ACTIVE',
          permissions: [{ permission: { code: 'property:publish' } }]
        }
      }
    ])

    expect(access.effectivePermissions).toEqual(['property:publish'])
  })
})
