import { describe, expect, it } from 'vitest'
import type { CandidateContribution } from '../../../src/modules/operations/reviewCases/candidateUnion'
import {
  buildEnrichedEffective,
  buildUnionFromContributions,
  CATALOGUE_SOURCE_CODE,
  hasUnresolvedUnionConflicts
} from '../../../src/modules/operations/reviewCases/candidateUnion'
import type { EffectiveRecord } from '../../../src/schemas/effectiveRecord'

function asContribution(
  contribution: Omit<CandidateContribution, 'effective'> & {
    effective: EffectiveRecord | Record<string, unknown>
  }
): CandidateContribution {
  return {
    ...contribution,
    effective: contribution.effective as EffectiveRecord
  }
}

function asEffective(value: Record<string, unknown>): EffectiveRecord {
  return value as EffectiveRecord
}

describe('candidateUnion', () => {
  it('detects conflicts across source contributions', () => {
    const { conflicts } = buildUnionFromContributions([
      asContribution({
        candidateId: 'a',
        sourceId: 's1',
        sourceCode: 'SRC1',
        observedAt: '2026-08-15T08:31:00Z',
        effective: {
          property: { title: 'Title A' }
        }
      }),
      asContribution({
        candidateId: 'b',
        sourceId: 's2',
        sourceCode: 'SRC2',
        observedAt: '2026-08-15T09:31:00Z',
        effective: {
          property: { title: 'Title B' }
        }
      })
    ])

    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]?.path).toBe('property.title')
    expect(hasUnresolvedUnionConflicts(conflicts)).toBe(true)
  })

  it('resolves agreed values without conflicts', () => {
    const { conflicts, fields } = buildUnionFromContributions([
      asContribution({
        candidateId: 'a',
        sourceId: 's1',
        sourceCode: 'SRC1',
        observedAt: '2026-08-15T08:31:00Z',
        effective: {
          property: { title: 'Same title' }
        }
      }),
      asContribution({
        candidateId: 'b',
        sourceId: 's2',
        sourceCode: 'SRC2',
        observedAt: '2026-08-15T09:31:00Z',
        effective: {
          property: { title: 'Same title' }
        }
      })
    ])

    expect(conflicts).toHaveLength(0)
    expect(
      fields.find((field: { path: string }) => field.path === 'property.title')
        ?.status
    ).toBe('agreed')
  })

  it('lets the portal overwrite the catalogue and keeps catalogue-only fields', () => {
    const catalogueEffective = asEffective({
      property: {
        title: 'Catalogue title',
        propertyType: 'OTHER'
      }
    })

    const { conflicts, fields } = buildUnionFromContributions(
      [
        asContribution({
          candidateId: 'a',
          sourceId: 's1',
          sourceCode: 'SRC1',
          observedAt: '2026-08-15T08:31:00Z',
          effective: {
            property: {
              title: 'Incoming title',
              propertyType: 'OTHER'
            }
          }
        })
      ],
      {},
      catalogueEffective
    )

    expect(conflicts).toEqual([])
    const titleField = fields.find((field) => field.path === 'property.title')
    expect(titleField?.value).toBe('Incoming title')
    expect(titleField?.status).toBe('selected')
    expect(titleField?.catalogueValue).toBe('Catalogue title')
  })

  it('resolves keep-catalogue and incoming choices into enriched effective', () => {
    const catalogueEffective = asEffective({
      property: {
        title: 'Keep me',
        propertyType: 'OTHER'
      },
      auction: {
        reservePrice: { amount: '1000.00', currency: 'INR' },
        status: 'DRAFT'
      }
    })
    const contributions = [
      asContribution({
        candidateId: 'a',
        sourceId: 's1',
        sourceCode: 'SRC1',
        observedAt: '2026-08-15T08:31:00Z',
        effective: {
          property: {
            title: 'Replace me',
            propertyType: 'OTHER'
          },
          auction: {
            reservePrice: { amount: '2000.00', currency: 'INR' },
            status: 'OPEN'
          }
        }
      })
    ]

    const enriched = buildEnrichedEffective(
      contributions,
      {
        'property.title': { __choice: 'catalogue' },
        'auction.reservePrice.amount': { __choice: 'incoming' }
      },
      catalogueEffective
    )

    expect((enriched.property as { title: string }).title).toBe('Keep me')
    expect(
      (enriched.auction as { reservePrice: { amount: string } }).reservePrice
        .amount
    ).toBe('2000.00')
  })

  it('treats scraper-only fields as enrichment on catalogue base', () => {
    const catalogueEffective = asEffective({
      property: {
        title: 'Existing',
        propertyType: 'OTHER'
      }
    })
    const contributions = [
      asContribution({
        candidateId: 'a',
        sourceId: 's1',
        sourceCode: 'SRC1',
        observedAt: '2026-08-15T08:31:00Z',
        effective: {
          property: {
            title: 'Existing',
            propertyType: 'OTHER',
            description: 'New description from scraper'
          }
        }
      })
    ]

    const { conflicts, fields } = buildUnionFromContributions(
      contributions,
      {},
      catalogueEffective
    )

    expect(conflicts).toHaveLength(0)
    expect(
      fields.find((field) => field.path === 'property.description')?.status
    ).toBe('enrichment')

    const enriched = buildEnrichedEffective(
      contributions,
      {},
      catalogueEffective
    )
    expect((enriched.property as { description: string }).description).toBe(
      'New description from scraper'
    )
    expect(hasUnresolvedUnionConflicts(conflicts)).toBe(false)
  })

  it('allows an operator to keep a null catalogue value', () => {
    const catalogueEffective = asEffective({
      property: {
        title: null,
        propertyType: 'OTHER'
      }
    })
    const contributions = [
      asContribution({
        candidateId: 'a',
        sourceId: 's1',
        sourceCode: 'SRC1',
        observedAt: '2026-08-15T08:31:00Z',
        effective: {
          property: {
            title: 'Incoming title',
            propertyType: 'OTHER'
          }
        }
      })
    ]

    const unresolved = buildUnionFromContributions(
      contributions,
      {},
      catalogueEffective
    )
    expect(unresolved.conflicts).toEqual([])

    const enriched = buildEnrichedEffective(
      contributions,
      { 'property.title': { __choice: 'catalogue' } },
      catalogueEffective
    )
    expect((enriched.property as { title: string | null }).title).toBeNull()
  })

  it('lets the newer observation from the same source win without a conflict', () => {
    const { conflicts, fields } = buildUnionFromContributions([
      asContribution({
        candidateId: 'older',
        sourceId: 's1',
        sourceCode: 'SRC1',
        observedAt: '2026-08-15T08:31:00Z',
        effective: {
          auction: { auctionStartsAt: '2026-05-10T00:00:00.000Z' }
        }
      }),
      asContribution({
        candidateId: 'newer',
        sourceId: 's1',
        sourceCode: 'SRC1',
        observedAt: '2026-08-16T08:31:00Z',
        effective: {
          auction: { auctionStartsAt: '2026-05-20T00:00:00.000Z' }
        }
      })
    ])

    expect(conflicts).toHaveLength(0)
    expect(
      fields.find((field) => field.path === 'auction.auctionStartsAt')?.value
    ).toBe('2026-05-20T00:00:00.000Z')
  })

  it('keeps both values when the same source ties on observedAt', () => {
    const observedAt = '2026-08-16T08:31:00Z'
    const first = asContribution({
      candidateId: 'a',
      sourceId: 's1',
      sourceCode: 'SRC1',
      observedAt,
      effective: { property: { title: 'One' } }
    })
    const second = asContribution({
      candidateId: 'b',
      sourceId: 's1',
      sourceCode: 'SRC1',
      observedAt,
      effective: { property: { title: 'Two' } }
    })

    for (const contributions of [
      [first, second],
      [second, first]
    ]) {
      const { conflicts } = buildUnionFromContributions(contributions)
      expect(conflicts.map((conflict) => conflict.path)).toContain(
        'property.title'
      )
    }
  })

  it('collapses an equal-time identical value to one observation', () => {
    const { conflicts, fields } = buildUnionFromContributions([
      asContribution({
        candidateId: 'b',
        sourceId: 's1',
        sourceCode: 'SRC1',
        observedAt: '2026-08-16T08:31:00Z',
        effective: { property: { title: 'Same' } }
      }),
      asContribution({
        candidateId: 'a',
        sourceId: 's1',
        sourceCode: 'SRC1',
        observedAt: '2026-08-16T08:31:00Z',
        effective: { property: { title: 'Same' } }
      })
    ])
    expect(conflicts).toHaveLength(0)
    const title = fields.find((field) => field.path === 'property.title')
    expect(title?.value).toBe('Same')
    expect(title?.sources).toHaveLength(1)
    expect(title?.sources[0]?.candidateId).toBe('a')
  })

  it('takes one portal, ignores a field, or stores a typed value', () => {
    const contributions = [
      asContribution({
        candidateId: 'a',
        sourceId: '11111111-1111-1111-1111-111111111111',
        sourceCode: 'SRC1',
        observedAt: '2026-08-15T08:31:00Z',
        effective: { property: { title: 'From A', city: 'Pune' } }
      }),
      asContribution({
        candidateId: 'b',
        sourceId: '22222222-2222-2222-2222-222222222222',
        sourceCode: 'SRC2',
        observedAt: '2026-08-15T09:31:00Z',
        effective: { property: { title: 'From B', city: 'Pune' } }
      })
    ]
    const catalogue = asEffective({
      property: { title: 'Auctra', city: 'Mumbai' }
    })

    const chosen = buildEnrichedEffective(
      contributions,
      {
        'property.title': {
          __choice: 'source',
          sourceId: '22222222-2222-2222-2222-222222222222'
        }
      },
      catalogue
    )
    expect(chosen.property?.title).toBe('From B')

    const ignored = buildEnrichedEffective(
      contributions,
      { 'property.title': { __choice: 'ignore' } },
      catalogue
    )
    expect(ignored.property?.title).toBe('Auctra')

    const typed = buildEnrichedEffective(
      contributions,
      { 'property.title': 'Typed by steward' },
      catalogue
    )
    expect(typed.property?.title).toBe('Typed by steward')
  })

  it('conflicts only when two portals disagree, offering just their values', () => {
    const { conflicts, fields } = buildUnionFromContributions(
      [
        asContribution({
          candidateId: 'a',
          sourceId: 's1',
          sourceCode: 'BAANKNET',
          observedAt: '2026-10-14T03:00:00Z',
          effective: { property: { title: 'Portal one title' } }
        }),
        asContribution({
          candidateId: 'b',
          sourceId: 's2',
          sourceCode: 'IBAPI',
          observedAt: '2026-10-14T04:00:00Z',
          effective: { property: { title: 'Portal two title' } }
        })
      ],
      {},
      asEffective({ property: { title: 'Catalogue title' } })
    )

    expect(conflicts.map((conflict) => conflict.path)).toEqual([
      'property.title'
    ])
    expect(conflicts[0]?.options.map((option) => option.value).sort()).toEqual([
      'Portal one title',
      'Portal two title'
    ])
    expect(
      fields.find((field) => field.path === 'property.title')?.status
    ).toBe('conflict')
  })
})
