import { describe, expect, it, vi } from 'vitest'
import {
  hasMeaningfulChange,
  summarizeListingChange
} from '../../../src/modules/catalogue/changeTracking'

describe('changeTracking', () => {
  it('detects content change when auction hash differs', () => {
    const summary = summarizeListingChange({
      observedAt: '2026-08-15T08:31:00Z',
      previousIdentityHash: 'a'.repeat(64),
      previousContentHash: 'b'.repeat(64),
      nextIdentityHash: 'a'.repeat(64),
      nextContentHash: 'e'.repeat(64)
    })

    expect(summary.identityChanged).toBe(false)
    expect(summary.contentChanged).toBe(true)
    expect(hasMeaningfulChange(summary)).toBe(true)
  })

  it('treats exact repeat as no meaningful change', () => {
    const hash = 'a'.repeat(64)
    const content = 'b'.repeat(64)
    const summary = summarizeListingChange({
      observedAt: '2026-08-15T08:31:00Z',
      previousIdentityHash: hash,
      previousContentHash: content,
      nextIdentityHash: hash,
      nextContentHash: content
    })

    expect(summary.identityChanged).toBe(false)
    expect(summary.contentChanged).toBe(false)
    expect(hasMeaningfulChange(summary)).toBe(false)
  })

  it('does not flag first observation as changed when prior hashes are null', () => {
    const summary = summarizeListingChange({
      observedAt: '2026-08-15T08:31:00Z',
      previousIdentityHash: null,
      previousContentHash: null,
      nextIdentityHash: 'a'.repeat(64),
      nextContentHash: 'b'.repeat(64)
    })

    expect(hasMeaningfulChange(summary)).toBe(false)
  })
})
