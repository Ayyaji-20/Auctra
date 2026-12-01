import { describe, expect, it } from 'vitest'
import { selectPrimaryPublicPhoto } from '../../../src/modules/discovery/primaryPublicPhoto'

function photo(input: {
  publicId: string
  isPrimary: boolean | null
  isPublic?: boolean
}) {
  return {
    publicId: input.publicId,
    isPrimary: input.isPrimary,
    isPublic: input.isPublic ?? true,
    reviewStatus: 'APPROVED',
    documentType: 'PHOTO'
  }
}

describe('selectPrimaryPublicPhoto', () => {
  it('prefers the primary public photo over publicId order', () => {
    const selected = selectPrimaryPublicPhoto([
      photo({ publicId: 'a', isPrimary: null }),
      photo({ publicId: 'b', isPrimary: true })
    ])
    expect(selected?.publicId).toBe('b')
  })

  it('falls back to the first public photo by publicId', () => {
    const selected = selectPrimaryPublicPhoto([
      photo({ publicId: 'm', isPrimary: null }),
      photo({ publicId: 'a', isPrimary: false })
    ])
    expect(selected?.publicId).toBe('a')
  })
})
