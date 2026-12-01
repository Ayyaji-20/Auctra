import { describe, expect, it } from 'vitest'
import {
  approvalProgress,
  auctionReference,
  catalogueReference,
  isPublishingDeskVisible,
  approvedReviewCase,
  propertyReference,
  publishingStatusFromProperty,
  websiteStateFromProperty
} from '../../../src/modules/operations/catalogue/catalogueVisibility'

describe('catalogue visibility', () => {
  it('takes the newest approved review case, ignoring an update still in review', () => {
    const original = {
      id: 'create',
      status: 'APPROVED',
      createdAt: new Date('2026-10-01'),
      closedAt: new Date('2026-10-02')
    }
    const reapproved = {
      id: 'update-approved',
      status: 'APPROVED',
      createdAt: new Date('2026-10-10'),
      closedAt: new Date('2026-10-11')
    }
    const pending = {
      id: 'update-open',
      status: 'OPEN',
      createdAt: new Date('2026-10-14'),
      closedAt: null
    }
    expect(approvedReviewCase([original, pending])?.id).toBe('create')
    expect(approvedReviewCase([original, reapproved, pending])?.id).toBe(
      'update-approved'
    )
    expect(approvedReviewCase([pending])?.id).toBe('update-open')
    expect(approvedReviewCase([])).toBeNull()
  })

  it('counts approval progress on the latest cycle', () => {
    expect(
      approvalProgress([
        { cycle: 1, level: 1, status: 'APPROVED' },
        { cycle: 2, level: 1, status: 'APPROVED' },
        { cycle: 2, level: 2, status: 'PENDING' }
      ])
    ).toEqual({ completed: 1, total: 2 })
  })

  it('keeps every property on the publishing desk, including during an update', () => {
    expect(isPublishingDeskVisible('DRAFT')).toBe(true)
    expect(isPublishingDeskVisible('ACTIVE')).toBe(true)
    expect(isPublishingDeskVisible('ARCHIVED')).toBe(true)
  })

  it('maps property status to website state', () => {
    expect(websiteStateFromProperty({ status: 'ACTIVE' })).toBe('PUBLISHED')
    expect(websiteStateFromProperty({ status: 'DRAFT' })).toBe('NOT_PUBLISHED')
    expect(
      websiteStateFromProperty({
        status: 'DRAFT',
        unpublishedAt: new Date('2026-09-01')
      })
    ).toBe('REMOVED')
    expect(websiteStateFromProperty({ status: 'ARCHIVED' })).toBe('REMOVED')
  })

  it('buckets the publishing desk from status and unpublishedAt', () => {
    expect(publishingStatusFromProperty({ status: 'ACTIVE' })).toBe('PUBLISHED')
    expect(publishingStatusFromProperty({ status: 'DRAFT' })).toBe('READY')
    expect(
      publishingStatusFromProperty({
        status: 'DRAFT',
        unpublishedAt: new Date('2026-09-01')
      })
    ).toBe('UNPUBLISHED')
    expect(publishingStatusFromProperty({ status: 'ARCHIVED' })).toBe(
      'ARCHIVED'
    )
  })

  it('builds a short catalogue reference from publicId', () => {
    expect(
      catalogueReference('PRP', 'b1111111-1111-4111-8111-111111111111')
    ).toBe('PRP-111111')
  })

  it('builds canonical property and auction references from referenceNumber', () => {
    expect(
      propertyReference({
        referenceNumber: 456n,
        publicId: 'b1111111-1111-4111-8111-111111111111'
      })
    ).toBe('PROP-000456')
    expect(
      auctionReference({
        referenceNumber: 789n,
        publicId: 'a1111111-1111-4111-8111-111111111111'
      })
    ).toBe('AUC-000789')
  })
})
