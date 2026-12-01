import { describe, expect, it } from 'vitest'
import { LISTING_FIELD_MAX } from '../../../src/modules/catalogue/listingFieldLimits'
import { candidateCorrectionPatchSchema } from '../../../src/schemas/candidateCorrection'

describe('candidate correction allowlist', () => {
  it('accepts enriched optional property and auction fields', () => {
    const parsed = candidateCorrectionPatchSchema.parse({
      property: {
        subType: 'Flat',
        isCorner: null,
        address: { locality: 'Bommasandra', district: 'Bengaluru Urban' }
      },
      auction: { bankAddress: 'LIC BUILDING...', legalAction: 'Under SARFAESI' }
    })
    expect(parsed.property?.address?.locality).toBe('Bommasandra')
    expect(parsed.property?.isCorner).toBeNull()
    expect(parsed.auction?.legalAction).toBe('Under SARFAESI')
  })

  it('accepts owner borrower guarantor and contact corrections', () => {
    const parsed = candidateCorrectionPatchSchema.parse({
      property: {
        ownerName: 'Owner Example',
        borrowerName: 'Borrower Example',
        borrowerAddress: 'Borrower address',
        guarantorName: 'Guarantor Example',
        guarantorAddress: 'Guarantor address'
      },
      auction: {
        contactName: 'Inspection Officer',
        contactPhone: '9999999999'
      }
    })
    expect(parsed.property?.borrowerName).toBe('Borrower Example')
    expect(parsed.auction?.contactPhone).toBe('9999999999')
  })

  it('rejects unknown property keys', () => {
    const result = candidateCorrectionPatchSchema.safeParse({
      property: { secretInternalFlag: 'must-not-correct' }
    })
    expect(result.success).toBe(false)
  })

  it('accepts an assetClass-only correction', () => {
    const parsed = candidateCorrectionPatchSchema.parse({
      assetClass: 'VEHICLE'
    })
    expect(parsed.assetClass).toBe('VEHICLE')
  })

  it('accepts compass codes and rejects direction labels for facing', () => {
    const parsed = candidateCorrectionPatchSchema.parse({
      property: { facing: 'NE' }
    })
    expect(parsed.property?.facing).toBe('NE')
    expect(
      candidateCorrectionPatchSchema.safeParse({
        property: { facing: 'North-East' }
      }).success
    ).toBe(false)
  })

  it('accepts listing text within the observed VARCHAR caps', () => {
    const title = `Corrected title ${'details '.repeat(80)}`.trim()
    const locality = `Bommasandra ${'x'.repeat(200)}`.slice(
      0,
      LISTING_FIELD_MAX.locality
    )
    const parsed = candidateCorrectionPatchSchema.parse({
      property: {
        title,
        address: { locality }
      }
    })
    expect(parsed.property?.title).toBe(title)
    expect(parsed.property?.address?.locality).toBe(locality)
  })
})
