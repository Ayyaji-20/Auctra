import { readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { loginAsCreatedGroupMember, loginAsGroup } from '../helpers/rbac'
import {
  createTestProperty,
  createTestSourceListing,
  getBaanknetSourceId,
  seedApprovedListing
} from '../helpers/cataloguePersistence'
import { getAdminUserId } from '../helpers/testDatabase'
import { computePropertyFingerprint } from '../../src/modules/catalogue/propertyFingerprint.service'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'
import {
  decideReviewCaseStep,
  submitReviewCaseForApproval,
  type ReviewCaseHttpDetail
} from '../helpers/approvalFlow'
import { loginAsAdminHeader } from '../helpers/authSession'

const runStartFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/run-start.valid-targeted.json'
    ),
    'utf8'
  )
)

const batchSingleFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/batch.valid-single-record.json'
    ),
    'utf8'
  )
)

describe('operations approver groups', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let scraper!: RegisteredScraper
  let opsAuth!: Record<string, string>
  let legalAuth!: Record<string, string>
  let bankAuth!: Record<string, string>
  let financeAuth!: Record<string, string>
  let adminAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    const baanknetId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetId)
    opsAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    legalAuth = (await loginAsCreatedGroupMember(app, 'LEGAL')).headers
    bankAuth = (await loginAsCreatedGroupMember(app, 'BANK')).headers
    financeAuth = (await loginAsCreatedGroupMember(app, 'FINANCE')).headers
    adminAuth = await loginAsAdminHeader(app)
  })

  afterAll(async () => {
    await app.close()
  })

  async function ingestDraftCase() {
    const start = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: { ...runStartFixture, clientRunId: randomUUID() }
    })
    const { crawlRunId } = expectSuccessEnvelope(start, 201).data as {
      crawlRunId: string
    }
    const sourceRecordId = `BN-AW-${randomUUID().slice(0, 8)}`
    const addressLine = `Portal ${sourceRecordId}`
    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
        headers: {
          'content-type': 'application/json',
          ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
          'idempotency-key': randomUUID()
        },
        payload: {
          ...batchSingleFixture,
          batchId: `batch-aw-${randomUUID().slice(0, 8)}`,
          records: [
            {
              ...batchSingleFixture.records[0],
              recordKey: `BAANKNET:${sourceRecordId}`,
              sourceRecordId,
              property: {
                ...batchSingleFixture.records[0].property,
                address: {
                  ...batchSingleFixture.records[0].property.address,
                  line1: addressLine
                }
              }
            }
          ]
        }
      }),
      201
    )
    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' }
    })
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })
    return { candidate, reviewCase, addressLine }
  }

  it('returns the seeded Legal/Bank then Finance workflow', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/approverGroups',
      headers: adminAuth
    })
    const data = expectSuccessEnvelope(response, 200).data as {
      items: Array<{
        id: string
        level: number
        name: string
        required: boolean
      }>
    }
    expect(data).not.toHaveProperty('version')
    expect(data.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 1,
          name: 'Legal',
          required: true
        }),
        expect.objectContaining({
          level: 1,
          name: 'Bank',
          required: true
        }),
        expect.objectContaining({
          level: 2,
          name: 'Finance',
          required: true
        })
      ])
    )
    expect(data.items).toHaveLength(3)
  })

  it('adds and removes a group from the approver groups list', async () => {
    const name = `Approval workflow test group ${randomUUID().slice(0, 8)}`
    const createdGroup = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: '/api/v1/groups',
        headers: { ...adminAuth, 'content-type': 'application/json' },
        payload: { name }
      }),
      201
    ).data as { id: string; name: string }

    let addedId: string | undefined
    try {
      const added = expectSuccessEnvelope(
        await app.inject({
          method: 'POST',
          url: '/api/v1/operations/approverGroups',
          headers: { ...adminAuth, 'content-type': 'application/json' },
          payload: { level: 3, groupId: createdGroup.id }
        }),
        201
      ).data as {
        id: string
        level: number
        name: string
        required: boolean
      }
      addedId = added.id
      expect(added).toMatchObject({
        level: 3,
        name: createdGroup.name,
        required: true
      })

      const afterAdd = expectSuccessEnvelope(
        await app.inject({
          method: 'GET',
          url: '/api/v1/operations/approverGroups',
          headers: adminAuth
        }),
        200
      ).data as { items: Array<{ name: string }> }
      expect(afterAdd.items).toHaveLength(4)

      expectErrorEnvelope(
        await app.inject({
          method: 'POST',
          url: '/api/v1/operations/approverGroups',
          headers: { ...adminAuth, 'content-type': 'application/json' },
          payload: { level: 1, groupId: createdGroup.id }
        }),
        422,
        'APPROVER_GROUP_INVALID'
      )

      expectErrorEnvelope(
        await app.inject({
          method: 'POST',
          url: '/api/v1/operations/approverGroups',
          headers: { ...adminAuth, 'content-type': 'application/json' },
          payload: {
            level: 3,
            groupId: '00000000-0000-4000-8000-000000000099'
          }
        }),
        422,
        'APPROVER_GROUP_INVALID'
      )

      expectSuccessEnvelope(
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/operations/approverGroups/${added.id}`,
          headers: adminAuth
        }),
        200
      )
      addedId = undefined

      const restored = expectSuccessEnvelope(
        await app.inject({
          method: 'GET',
          url: '/api/v1/operations/approverGroups',
          headers: adminAuth
        }),
        200
      ).data as { items: Array<{ name: string }> }
      expect(restored.items).toHaveLength(3)
      expect(restored.items.map((item) => item.name).sort()).toEqual([
        'Bank',
        'Finance',
        'Legal'
      ])

      expectErrorEnvelope(
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/operations/approverGroups/${added.id}`,
          headers: adminAuth
        }),
        404,
        'APPROVER_GROUP_NOT_FOUND'
      )

      const opsDenied = await app.inject({
        method: 'GET',
        url: '/api/v1/operations/approverGroups',
        headers: opsAuth
      })
      expectErrorEnvelope(opsDenied, 403, 'FORBIDDEN')

      expectErrorEnvelope(
        await app.inject({
          method: 'POST',
          url: '/api/v1/operations/approverGroups',
          headers: { ...opsAuth, 'content-type': 'application/json' },
          payload: { level: 3, groupId: createdGroup.id }
        }),
        403,
        'FORBIDDEN'
      )
    } finally {
      if (addedId) {
        await app.inject({
          method: 'DELETE',
          url: `/api/v1/operations/approverGroups/${addedId}`,
          headers: adminAuth
        })
      }
    }
  })

  it('opens an approval inbox for Legal and Bank, not Finance or ops', async () => {
    const { reviewCase } = await ingestDraftCase()
    expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    )

    const legalInbox = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/operations/reviewCases?inbox=approval',
        headers: legalAuth
      }),
      200
    ).data as { items: Array<{ reviewCaseId: string }> }
    expect(
      legalInbox.items.some((item) => item.reviewCaseId === reviewCase.id)
    ).toBe(true)

    const financeInbox = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/operations/reviewCases?inbox=approval',
        headers: financeAuth
      }),
      200
    ).data as { items: Array<{ reviewCaseId: string }> }
    expect(
      financeInbox.items.some((item) => item.reviewCaseId === reviewCase.id)
    ).toBe(false)

    expectErrorEnvelope(
      await app.inject({
        method: 'GET',
        url: '/api/v1/operations/reviewCases?inbox=approval',
        headers: opsAuth
      }),
      403,
      'FORBIDDEN'
    )
  })

  it('keeps Finance blocked until Legal and Bank approve, then writes Property DRAFT', async () => {
    const { candidate, reviewCase } = await ingestDraftCase()
    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    ).data as ReviewCaseHttpDetail
    const version = submitted.reviewCase.version
    expect(submitted.reviewCase.status).toBe('OPEN')
    expect(submitted.approval.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Legal', status: 'PENDING' }),
        expect.objectContaining({ name: 'Bank', status: 'PENDING' }),
        expect.objectContaining({ name: 'Finance', status: 'BLOCKED' })
      ])
    )

    expectErrorEnvelope(
      await decideReviewCaseStep(app, financeAuth, reviewCase.id, {
        version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      409,
      'REVIEW_CASE_STEP_NOT_PENDING'
    )

    expectSuccessEnvelope(
      await decideReviewCaseStep(app, legalAuth, reviewCase.id, {
        version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      200
    )
    expectErrorEnvelope(
      await decideReviewCaseStep(app, legalAuth, reviewCase.id, {
        version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      409,
      'REVIEW_CASE_STEP_NOT_PENDING'
    )
    expectErrorEnvelope(
      await decideReviewCaseStep(app, financeAuth, reviewCase.id, {
        version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      409,
      'REVIEW_CASE_STEP_NOT_PENDING'
    )

    expectSuccessEnvelope(
      await decideReviewCaseStep(app, bankAuth, reviewCase.id, {
        version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      200
    )

    const last = expectSuccessEnvelope(
      await decideReviewCaseStep(app, financeAuth, reviewCase.id, {
        version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      200
    ).data as ReviewCaseHttpDetail

    expect(last.reviewCase.status).toBe('APPROVED')
    expect(last.reviewCase.canonicalPropertyId).toBeTruthy()
    const property = await app.prisma.property.findUniqueOrThrow({
      where: { id: last.reviewCase.canonicalPropertyId! }
    })
    expect(property.status).toBe('DRAFT')
    const approvedCandidate =
      await app.prisma.ingestionCandidate.findUniqueOrThrow({
        where: { id: candidate.id }
      })
    expect(approvedCandidate.status).toBe('APPROVED')
  })

  it('returns a draft to data entry on request-changes and restarts all steps', async () => {
    const { candidate, reviewCase } = await ingestDraftCase()
    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    ).data as ReviewCaseHttpDetail
    const version = submitted.reviewCase.version

    expectSuccessEnvelope(
      await decideReviewCaseStep(app, legalAuth, reviewCase.id, {
        version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      200
    )

    const sentBack = expectSuccessEnvelope(
      await decideReviewCaseStep(app, bankAuth, reviewCase.id, {
        version,
        decision: 'REQUEST_CHANGES',
        reasonCode: 'OPERATOR_DECISION',
        reasonNote: 'Fix the address line'
      }),
      200
    ).data as ReviewCaseHttpDetail

    expect(sentBack.reviewCase.status).toBe('OPEN')
    expect(sentBack.approval.submittedForApprovalAt).toBeNull()
    expect(sentBack.approval.approvalInProgress).toBe(false)
    const updatedCandidate =
      await app.prisma.ingestionCandidate.findUniqueOrThrow({
        where: { id: candidate.id }
      })
    expect(updatedCandidate.status).toBe('DRAFT')
    expect(
      sentBack.approval.items
        .filter((step) => step.level >= 1)
        .every((step) => step.status === 'CANCELLED')
    ).toBe(true)

    const resubmitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        sentBack.reviewCase.version
      ),
      200
    ).data as ReviewCaseHttpDetail
    expect(resubmitted.approval.cycle).toBe(submitted.approval.cycle + 1)
    expect(
      resubmitted.approval.items.filter(
        (step) => step.status === 'PENDING' || step.status === 'BLOCKED'
      )
    ).toHaveLength(3)
  })

  it('rejects without creating a property', async () => {
    const { reviewCase } = await ingestDraftCase()
    const propertyCountBefore = await app.prisma.property.count()
    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    ).data as ReviewCaseHttpDetail

    expectErrorEnvelope(
      await decideReviewCaseStep(app, opsAuth, reviewCase.id, {
        version: submitted.reviewCase.version,
        decision: 'REJECT',
        reasonCode: 'INVALID_DATA',
        reasonNote: 'Ops cannot reject'
      }),
      403,
      'FORBIDDEN'
    )

    expectSuccessEnvelope(
      await decideReviewCaseStep(app, legalAuth, reviewCase.id, {
        version: submitted.reviewCase.version,
        decision: 'REJECT',
        reasonCode: 'INVALID_DATA',
        reasonNote: 'Title is defective'
      }),
      200
    )

    expect(await app.prisma.property.count()).toBe(propertyCountBefore)
    const stored = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCase.id }
    })
    expect(stored.status).toBe('REJECTED')
  })

  it('locks candidate and draft edits while pending approval', async () => {
    const { candidate, reviewCase } = await ingestDraftCase()
    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    ).data as ReviewCaseHttpDetail

    expectErrorEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/reviewCases/${reviewCase.id}/draft`,
        headers: { ...opsAuth, 'content-type': 'application/json' },
        payload: {
          version: submitted.reviewCase.version,
          fieldSelections: { 'property.title': 'Locked' }
        }
      }),
      409,
      'REVIEW_CASE_APPROVAL_IN_PROGRESS'
    )

    const pendingCandidate =
      await app.prisma.ingestionCandidate.findUniqueOrThrow({
        where: { id: candidate.id }
      })
    expectErrorEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/candidates/${candidate.id}`,
        headers: { ...opsAuth, 'content-type': 'application/json' },
        payload: {
          version: pendingCandidate.version,
          reasonCode: 'DATA_FIX',
          corrections: { property: { title: 'Locked' } }
        }
      }),
      409,
      'REVIEW_CASE_APPROVAL_IN_PROGRESS'
    )
  })

  it('lets an approver correct a candidate while approval is pending', async () => {
    const { candidate, reviewCase } = await ingestDraftCase()
    expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    )
    const pendingCandidate =
      await app.prisma.ingestionCandidate.findUniqueOrThrow({
        where: { id: candidate.id }
      })

    const corrected = expectSuccessEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/candidates/${candidate.id}`,
        headers: { ...legalAuth, 'content-type': 'application/json' },
        payload: {
          version: pendingCandidate.version,
          reasonCode: 'DATA_FIX',
          corrections: { property: { title: 'Approver edit' } }
        }
      }),
      200
    ).data as { candidate: { status: string; version: number } }

    expect(corrected.candidate.status).toBe('PENDING_APPROVAL')
    expect(corrected.candidate.version).toBe(pendingCandidate.version + 1)
  })

  async function ingestPortalRecord(
    sourceRecordId: string,
    patch: {
      observedAt?: string
      listingHash?: string
      auctionHash?: string
      title?: string
      addressLine?: string
    } = {},
    customScraper = scraper
  ) {
    const start = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(
          customScraper.credential.keyId,
          customScraper.credential.secret
        ),
        'idempotency-key': randomUUID()
      },
      payload: { ...runStartFixture, clientRunId: randomUUID() }
    })
    const { crawlRunId } = expectSuccessEnvelope(start, 201).data as {
      crawlRunId: string
    }
    const base = batchSingleFixture.records[0]
    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
        headers: {
          'content-type': 'application/json',
          ...bearerHeader(
            customScraper.credential.keyId,
            customScraper.credential.secret
          ),
          'idempotency-key': randomUUID()
        },
        payload: {
          ...batchSingleFixture,
          batchId: `batch-aw-${randomUUID().slice(0, 8)}`,
          records: [
            {
              ...base,
              recordKey: `BAANKNET:${sourceRecordId}`,
              sourceRecordId,
              observedAt: patch.observedAt ?? base.observedAt,
              hashes: {
                ...base.hashes,
                listingHash: patch.listingHash ?? base.hashes.listingHash,
                auctionHash: patch.auctionHash ?? base.hashes.auctionHash
              },
              property: {
                ...base.property,
                title: patch.title ?? base.property.title,
                address: {
                  ...base.property.address,
                  line1: patch.addressLine ?? base.property.address.line1
                }
              }
            }
          ]
        }
      }),
      201
    )
  }

  async function resolveReviewCaseConflictsBeforeApproval(
    reviewCaseId: string
  ) {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const detail = expectSuccessEnvelope(
        await app.inject({
          method: 'GET',
          url: `/api/v1/operations/reviewCases/${reviewCaseId}`,
          headers: opsAuth
        }),
        200
      ).data as ReviewCaseHttpDetail & {
        union: { conflicts: Array<{ path: string }> }
      }

      if (detail.union.conflicts.length === 0) {
        return app.prisma.reviewCase.findUniqueOrThrow({
          where: { id: reviewCaseId }
        })
      }

      const current = await app.prisma.reviewCase.findUniqueOrThrow({
        where: { id: reviewCaseId },
        select: {
          version: true,
          fieldSelections: true
        }
      })

      const existingSelections =
        current.fieldSelections !== null &&
        typeof current.fieldSelections === 'object' &&
        !Array.isArray(current.fieldSelections)
          ? (current.fieldSelections as Record<string, unknown>)
          : {}

      const fieldSelections = {
        ...existingSelections,
        ...Object.fromEntries(
          detail.union.conflicts.map((conflict) => {
            const conflictWithOptions = conflict as unknown as {
              path: string
              options: Array<{
                sources: Array<{ sourceId: string; sourceCode: string }>
              }>
            }

            const selectedSource = conflictWithOptions.options
              .flatMap((option) => option.sources)
              .find((source) => source.sourceCode !== 'CATALOGUE')

            if (!selectedSource) {
              throw new Error(
                `No candidate source available for conflict: ${conflict.path}`
              )
            }

            return [
              conflict.path,
              {
                __choice: 'source' as const,
                sourceId: selectedSource.sourceId
              }
            ]
          })
        )
      }

      expectSuccessEnvelope(
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/operations/reviewCases/${reviewCaseId}/draft`,
          headers: {
            ...opsAuth,
            'content-type': 'application/json'
          },
          payload: {
            version: current.version,
            fieldSelections
          }
        }),
        200
      )
    }

    const finalDetail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/reviewCases/${reviewCaseId}`,
        headers: opsAuth
      }),
      200
    ).data as ReviewCaseHttpDetail & {
      union: { conflicts: Array<{ path: string }> }
    }

    expect(
      finalDetail.union.conflicts,
      'Expected all review-case conflicts to be resolved before approval'
    ).toHaveLength(0)

    return app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
  }

  async function seedLinkedPropertyForObservationTest(sourceRecordId: string) {
    const adminId = await getAdminUserId(app.prisma)
    const addressLine = `Linked listing ${sourceRecordId}`
    const property = await createTestProperty(app.prisma, adminId, {
      status: 'ACTIVE',
      propertyTypeCode: 'OTHER',
      addressLine,
      city: 'Bengaluru',
      stateCode: 'Karnataka',
      countryCode: 'IN',
      propertyFingerprint: computePropertyFingerprint({
        propertyType: 'OTHER',
        address: {
          line1: addressLine,
          city: 'Bengaluru',
          state: 'Karnataka',
          country: 'IN'
        }
      })
    })
    const listing = await createTestSourceListing(
      app.prisma,
      {
        adminId,
        propertyId: property.id,
        sourceId: scraper.sourceId,
        sourceRecordId
      },
      {
        identityHash: 'a'.repeat(64),
        contentHash: 'b'.repeat(64)
      }
    )

    return { property, listing, addressLine }
  }

  it('replaces a draft candidate in place and leaves recrawlReset false', async () => {
    const { reviewCase, addressLine } = await ingestDraftCase()
    const stored = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCase.id },
      include: { candidates: true }
    })
    const sourceRecordId = stored.candidates[0]?.sourceRecordId
    expect(sourceRecordId).toBeTruthy()
    await ingestPortalRecord(sourceRecordId!, {
      observedAt: '2026-08-16T08:31:00Z',
      listingHash: 'c'.repeat(64),
      title: 'Updated before submit',
      addressLine
    })

    const queued = await app.prisma.ingestionCandidate.count({
      where: { reviewCaseId: reviewCase.id, queueDisposition: 'QUEUE' }
    })
    expect(queued).toBe(1)
    const detail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/reviewCases/${reviewCase.id}`,
        headers: opsAuth
      }),
      200
    ).data as ReviewCaseHttpDetail & {
      reviewCase: { recrawlReset: boolean }
    }
    expect(detail.reviewCase.recrawlReset).toBe(false)
    expect(detail.approval.submittedForApprovalAt).toBeNull()
  })

  it("records when new portal data replaces a steward's saved edits", async () => {
    const { reviewCase, addressLine } = await ingestDraftCase()
    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { reviewCaseId: reviewCase.id, queueDisposition: 'QUEUE' }
    })
    expectSuccessEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/candidates/${candidate.id}`,
        headers: { ...opsAuth, 'content-type': 'application/json' },
        payload: {
          version: candidate.version,
          reasonCode: 'DATA_FIX',
          corrections: { property: { title: 'Steward edit' } }
        }
      }),
      200
    )

    await ingestPortalRecord(candidate.sourceRecordId!, {
      observedAt: '2026-08-17T08:31:00Z',
      listingHash: 'e'.repeat(64),
      title: 'Portal title',
      addressLine
    })

    const invalidated = await app.prisma.auditEvent.findFirstOrThrow({
      where: {
        targetId: reviewCase.id,
        action: 'REVIEW_CASE_DRAFT_INVALIDATED',
        actorType: 'SCRAPER'
      }
    })
    expect(invalidated.beforeData).toMatchObject({
      candidateId: candidate.id,
      editedFields: ['property.title']
    })
    expect(invalidated.afterData).toMatchObject({ reason: 'NEW_PORTAL_DATA' })
    const live = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: candidate.id }
    })
    expect(live.correctedData).toBeNull()
  })

  it('clears an in-progress approval when the same portal changes', async () => {
    const { reviewCase, addressLine } = await ingestDraftCase()
    const stored = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCase.id },
      include: { candidates: true }
    })
    const sourceRecordId = stored.candidates[0]!.sourceRecordId!
    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    ).data as ReviewCaseHttpDetail
    expectSuccessEnvelope(
      await decideReviewCaseStep(app, legalAuth, reviewCase.id, {
        version: submitted.reviewCase.version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      200
    )

    await ingestPortalRecord(sourceRecordId, {
      observedAt: '2026-08-17T08:31:00Z',
      listingHash: 'd'.repeat(64),
      title: 'Changed during approval',
      addressLine
    })

    const detail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/reviewCases/${reviewCase.id}`,
        headers: opsAuth
      }),
      200
    ).data as ReviewCaseHttpDetail & {
      reviewCase: { recrawlReset: boolean }
    }
    expect(detail.reviewCase.recrawlReset).toBe(true)
    expect(detail.approval.submittedForApprovalAt).toBeNull()

    const reset = await app.prisma.auditEvent.findFirstOrThrow({
      where: { targetId: reviewCase.id, action: 'REVIEW_CASE_APPROVAL_RESET' }
    })
    expect(reset.actorType).toBe('SCRAPER')
    expect(reset.afterData).toMatchObject({
      reason: 'NEW_PORTAL_DATA',
      sourceRecordId
    })
    const resetSteps = (
      reset.beforeData as {
        steps: Array<{ group: string; status: string }>
      }
    ).steps
    expect(resetSteps).toContainEqual(
      expect.objectContaining({ group: 'Legal', status: 'APPROVED' })
    )
    const listed = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/reviewCases?q=${reviewCase.id}`,
        headers: opsAuth
      }),
      200
    ).data as { items: Array<{ reviewCaseId: string; recrawlReset: boolean }> }
    expect(
      listed.items.find((item) => item.reviewCaseId === reviewCase.id)
        ?.recrawlReset
    ).toBe(true)
    expect(
      detail.approval.items.find((step) => step.name === 'Legal')?.status
    ).not.toBe('APPROVED')

    expectErrorEnvelope(
      await decideReviewCaseStep(app, legalAuth, reviewCase.id, {
        version: submitted.reviewCase.version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      409,
      'VERSION_CONFLICT'
    )

    const resubmitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        detail.reviewCase.version
      ),
      200
    ).data as ReviewCaseHttpDetail & {
      reviewCase: { recrawlReset: boolean }
    }
    expect(resubmitted.reviewCase.recrawlReset).toBe(false)
  })

  it.each(['DRAFT', 'ACTIVE'] as const)(
    'resets approval for a changed linked listing while the property remains %s',
    async (propertyStatus) => {
      const sourceRecordId = `BN-LINKED-${propertyStatus}-${randomUUID().slice(0, 8)}`
      const adminId = await getAdminUserId(app.prisma)

      const { property } = await seedApprovedListing(app.prisma, adminId, {
        sourceId: scraper.sourceId,
        sourceRecordId,
        identityHash: 'a'.repeat(64),
        contentHash: 'b'.repeat(64)
      })

      if (propertyStatus !== property.status) {
        await app.prisma.property.update({
          where: { id: property.id },
          data: { status: propertyStatus }
        })
      }

      // Stage the first update against the existing linked property.
      await ingestPortalRecord(sourceRecordId, {
        observedAt: '2026-08-16T08:31:00Z',
        auctionHash: 'e'.repeat(64),
        title: 'First staged update',
        addressLine: property.addressLine
      })

      const firstCandidate =
        await app.prisma.ingestionCandidate.findFirstOrThrow({
          where: {
            sourceRecordId,
            queueDisposition: 'QUEUE'
          },
          orderBy: { observedAt: 'desc' }
        })

      expect(firstCandidate.reviewCaseId).toBeTruthy()

      const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
        where: { id: firstCandidate.reviewCaseId! }
      })

      // Resolve any catalogue conflicts before the initial approval submission.
      const reviewDetail = expectSuccessEnvelope(
        await app.inject({
          method: 'GET',
          url: `/api/v1/operations/reviewCases/${reviewCase.id}`,
          headers: opsAuth
        }),
        200
      ).data as ReviewCaseHttpDetail & {
        union: {
          conflicts: Array<{ path: string }>
        }
      }

      const fieldSelections = Object.fromEntries(
        reviewDetail.union.conflicts.map((conflict) => [
          conflict.path,
          { __choice: 'incoming' as const }
        ])
      )

      if (reviewDetail.union.conflicts.length > 0) {
        const resolveResponse = await app.inject({
          method: 'PATCH',
          url: `/api/v1/operations/reviewCases/${reviewCase.id}/draft`,
          headers: {
            ...opsAuth,
            'content-type': 'application/json'
          },
          payload: {
            version: reviewCase.version,
            fieldSelections
          }
        })

        expectSuccessEnvelope(resolveResponse, 200)
      }

      // Resolving conflicts may increment the case version; reload it.
      const caseReadyForApproval =
        await app.prisma.reviewCase.findUniqueOrThrow({
          where: { id: reviewCase.id }
        })

      const submitResponse = await submitReviewCaseForApproval(
        app,
        opsAuth,
        caseReadyForApproval.id,
        caseReadyForApproval.version
      )

      const submitted = expectSuccessEnvelope(submitResponse, 200)
        .data as ReviewCaseHttpDetail

      // Start the approval cycle by approving the first step.
      expectSuccessEnvelope(
        await decideReviewCaseStep(app, legalAuth, reviewCase.id, {
          version: submitted.reviewCase.version,
          decision: 'APPROVE',
          reasonCode: 'DATA_REVIEWED'
        }),
        200
      )

      // A newer source observation changes the listing while approval is underway.
      await ingestPortalRecord(sourceRecordId, {
        observedAt: '2026-08-17T08:31:00Z',
        auctionHash: 'f'.repeat(64),
        title: 'Second staged update',
        addressLine: property.addressLine
      })

      const detail = expectSuccessEnvelope(
        await app.inject({
          method: 'GET',
          url: `/api/v1/operations/reviewCases/${reviewCase.id}`,
          headers: opsAuth
        }),
        200
      ).data as ReviewCaseHttpDetail & {
        reviewCase: { recrawlReset: boolean }
      }

      const currentProperty = await app.prisma.property.findUniqueOrThrow({
        where: { id: property.id }
      })

      const newestCandidate =
        await app.prisma.ingestionCandidate.findFirstOrThrow({
          where: {
            sourceRecordId,
            observedAt: new Date('2026-08-17T08:31:00Z')
          }
        })

      // The old approval cycle must be reset.
      expect(detail.reviewCase.status).toBe('OPEN')
      expect(detail.reviewCase.recrawlReset).toBe(true)
      expect(detail.approval.submittedForApprovalAt).toBeNull()

      const cancelledApprovalSteps =
        await app.prisma.reviewCaseApprovalStep.findMany({
          where: {
            reviewCaseId: reviewCase.id,
            cycle: submitted.approval.cycle
          },
          select: {
            status: true
          }
        })

      expect(cancelledApprovalSteps.length).toBeGreaterThan(0)
      expect(
        cancelledApprovalSteps.every((step) => step.status === 'CANCELLED')
      ).toBe(true)

      // The newer observation remains queued on the same review case.
      expect(newestCandidate.reviewCaseId).toBe(reviewCase.id)
      expect(newestCandidate.queueDisposition).toBe('QUEUE')

      // Neither DRAFT nor ACTIVE catalogue data changes before reapproval.
      expect(currentProperty.status).toBe(propertyStatus)
      expect(currentProperty.title).toBe(property.title)
    }
  )

  it('supersedes an in-review linked update when a newer observation returns to catalogue data', async () => {
    const sourceRecordId = `BN-REVERT-APPROVAL-${randomUUID().slice(0, 8)}`
    const { property, listing, addressLine } =
      await seedLinkedPropertyForObservationTest(sourceRecordId)

    await ingestPortalRecord(sourceRecordId, {
      observedAt: '2026-08-16T08:31:00Z',
      auctionHash: 'e'.repeat(64),
      title: 'A2 staged title',
      addressLine
    })

    const a2 = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, queueDisposition: 'QUEUE' },
      orderBy: { observedAt: 'desc' }
    })
    expect(a2.reviewCaseId).toBeTruthy()
    const reviewCaseId = a2.reviewCaseId!

    const currentCase =
      await resolveReviewCaseConflictsBeforeApproval(reviewCaseId)
    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCaseId,
        currentCase.version
      ),
      200
    ).data as ReviewCaseHttpDetail

    expectSuccessEnvelope(
      await decideReviewCaseStep(app, legalAuth, reviewCaseId, {
        version: submitted.reviewCase.version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      200
    )

    // A newer observation returns to the original source-listing hash (A1).
    await ingestPortalRecord(sourceRecordId, {
      observedAt: '2026-08-17T08:31:00Z',
      auctionHash: 'b'.repeat(64),
      title: property.title ?? batchSingleFixture.records[0].property.title,
      addressLine
    })

    const staleA2 = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: a2.id }
    })
    const revertedA1 = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: {
        sourceRecordId,
        observedAt: new Date('2026-08-17T08:31:00Z')
      }
    })
    const finalCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
    const cancelledSteps = await app.prisma.reviewCaseApprovalStep.findMany({
      where: {
        reviewCaseId,
        cycle: submitted.approval.cycle
      },
      select: { status: true }
    })
    const listingAfter = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: listing.id }
    })
    const propertyAfter = await app.prisma.property.findUniqueOrThrow({
      where: { id: property.id }
    })

    expect(staleA2.status).toBe('DUPLICATE')
    expect(staleA2.queueDisposition).toBe('HIDDEN_DUPLICATE')
    expect(revertedA1.status).toBe('APPROVED')
    expect(revertedA1.queueDisposition).toBe('RESOLVED')
    expect(revertedA1.reviewCaseId).toBe(reviewCaseId)
    expect(finalCase.status).toBe('SUPERSEDED')
    expect(finalCase.submittedForApprovalAt).toBeNull()
    expect(
      await app.prisma.ingestionCandidate.count({
        where: { reviewCaseId, queueDisposition: 'QUEUE' }
      })
    ).toBe(0)
    expect(cancelledSteps.length).toBeGreaterThan(0)
    expect(cancelledSteps.every((step) => step.status === 'CANCELLED')).toBe(
      true
    )
    expect(listingAfter.identityHash).toBe('a'.repeat(64))
    expect(listingAfter.contentHash).toBe('b'.repeat(64))
    expect(propertyAfter.status).toBe('ACTIVE')
    expect(propertyAfter.title).toBe(property.title)
  })

  it('keeps a review case open when a source reverts but another source still has queued work', async () => {
    const sourceRecordId = `BN-REVERT-MULTI-A-${randomUUID().slice(0, 8)}`
    const { property, listing, addressLine } =
      await seedLinkedPropertyForObservationTest(sourceRecordId)

    await ingestPortalRecord(sourceRecordId, {
      observedAt: '2026-08-16T08:31:00Z',
      auctionHash: 'e'.repeat(64),
      title: 'A2 staged title',
      addressLine
    })

    const a2 = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, queueDisposition: 'QUEUE' },
      orderBy: { observedAt: 'desc' }
    })
    expect(a2.reviewCaseId).toBeTruthy()
    const reviewCaseId = a2.reviewCaseId!

    // Create a second source whose fingerprint resolves to the same property.
    const sourceB = await app.prisma.source.create({
      data: {
        code: `SRC-B-${randomUUID().slice(0, 8)}`,
        name: 'Reversion test source B',
        baseUrl: 'http://source-b.invalid'
      }
    })
    const scraperB = await registerScraper(app, sourceB.id)
    const sourceRecordIdB = `SRC-B-REVERT-${randomUUID().slice(0, 8)}`
    await ingestPortalRecord(
      sourceRecordIdB,
      {
        observedAt: '2026-08-16T08:32:00Z',
        listingHash: 'c'.repeat(64),
        auctionHash: 'd'.repeat(64),
        title: 'Source B queued data',
        addressLine
      },
      scraperB
    )

    const sourceBCandidate =
      await app.prisma.ingestionCandidate.findFirstOrThrow({
        where: {
          sourceRecordId: sourceRecordIdB,
          queueDisposition: 'QUEUE'
        }
      })
    expect(sourceBCandidate.reviewCaseId).toBe(reviewCaseId)

    const currentCase =
      await resolveReviewCaseConflictsBeforeApproval(reviewCaseId)
    const submitResponse = await submitReviewCaseForApproval(
      app,
      opsAuth,
      reviewCaseId,
      currentCase.version
    )

    const submitted = expectSuccessEnvelope(submitResponse, 200)
      .data as ReviewCaseHttpDetail

    expectSuccessEnvelope(
      await decideReviewCaseStep(app, legalAuth, reviewCaseId, {
        version: submitted.reviewCase.version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      200
    )

    // Source A returns to A1 while source B's candidate remains relevant.
    await ingestPortalRecord(sourceRecordId, {
      observedAt: '2026-08-17T08:31:00Z',
      auctionHash: 'b'.repeat(64),
      title: property.title ?? batchSingleFixture.records[0].property.title,
      addressLine
    })

    const staleA2 = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: a2.id }
    })
    const revertedA1 = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: {
        sourceRecordId,
        observedAt: new Date('2026-08-17T08:31:00Z')
      }
    })
    const sourceBAfter = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: sourceBCandidate.id }
    })
    const finalCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
    const cancelledSteps = await app.prisma.reviewCaseApprovalStep.findMany({
      where: {
        reviewCaseId,
        cycle: submitted.approval.cycle
      },
      select: { status: true }
    })
    const listingAfter = await app.prisma.sourceListing.findUniqueOrThrow({
      where: { id: listing.id }
    })
    const propertyAfter = await app.prisma.property.findUniqueOrThrow({
      where: { id: property.id }
    })

    expect(staleA2.status).toBe('DUPLICATE')
    expect(staleA2.queueDisposition).toBe('HIDDEN_DUPLICATE')
    expect(revertedA1.status).toBe('APPROVED')
    expect(revertedA1.queueDisposition).toBe('RESOLVED')
    expect(sourceBAfter.reviewCaseId).toBe(reviewCaseId)
    expect(sourceBAfter.queueDisposition).toBe('QUEUE')
    expect(sourceBAfter.status).toBe('DRAFT')
    expect(finalCase.status).toBe('OPEN')
    expect(finalCase.submittedForApprovalAt).toBeNull()
    expect(
      await app.prisma.ingestionCandidate.count({
        where: { reviewCaseId, queueDisposition: 'QUEUE' }
      })
    ).toBe(1)
    expect(cancelledSteps.length).toBeGreaterThan(0)
    expect(cancelledSteps.every((step) => step.status === 'CANCELLED')).toBe(
      true
    )
    expect(listingAfter.identityHash).toBe('a'.repeat(64))
    expect(listingAfter.contentHash).toBe('b'.repeat(64))
    expect(propertyAfter.status).toBe('ACTIVE')
    expect(propertyAfter.title).toBe(property.title)
  })

  it('leaves approval intact when the same portal recrawl is unchanged', async () => {
    const { reviewCase, addressLine } = await ingestDraftCase()
    const stored = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCase.id },
      include: { candidates: true }
    })
    const sourceRecordId = stored.candidates[0]!.sourceRecordId!
    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        reviewCase.id,
        reviewCase.version
      ),
      200
    ).data as ReviewCaseHttpDetail
    expectSuccessEnvelope(
      await decideReviewCaseStep(app, legalAuth, reviewCase.id, {
        version: submitted.reviewCase.version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      200
    )

    await ingestPortalRecord(sourceRecordId, {
      observedAt: '2026-08-18T08:31:00Z',
      addressLine
    })

    const detail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/reviewCases/${reviewCase.id}`,
        headers: opsAuth
      }),
      200
    ).data as ReviewCaseHttpDetail & {
      reviewCase: { recrawlReset: boolean }
    }
    expect(detail.reviewCase.recrawlReset).toBe(false)
    expect(detail.approval.submittedForApprovalAt).not.toBeNull()
    expect(
      detail.approval.items.find((step) => step.name === 'Legal')?.status
    ).toBe('APPROVED')
  })

  it('adds a second portal to the open case instead of fingerprinting a new house', async () => {
    const first = await ingestDraftCase()
    const secondId = `BN-AW-${randomUUID().slice(0, 8)}`
    await ingestPortalRecord(secondId, {
      listingHash: 'e'.repeat(64),
      auctionHash: 'f'.repeat(64),
      addressLine: first.addressLine
    })
    const second = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId: secondId, queueDisposition: 'QUEUE' }
    })
    expect(second.reviewCaseId).toBe(first.reviewCase.id)
    const queued = await app.prisma.ingestionCandidate.count({
      where: {
        reviewCaseId: first.reviewCase.id,
        queueDisposition: 'QUEUE'
      }
    })
    expect(queued).toBe(2)
  })

  it('clears approval when a new portal joins a case already in review', async () => {
    const first = await ingestDraftCase()
    const submitted = expectSuccessEnvelope(
      await submitReviewCaseForApproval(
        app,
        opsAuth,
        first.reviewCase.id,
        first.reviewCase.version
      ),
      200
    ).data as ReviewCaseHttpDetail
    expectSuccessEnvelope(
      await decideReviewCaseStep(app, legalAuth, first.reviewCase.id, {
        version: submitted.reviewCase.version,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }),
      200
    )

    await ingestPortalRecord(`BN-AW-${randomUUID().slice(0, 8)}`, {
      listingHash: 'a'.repeat(64),
      auctionHash: 'b'.repeat(64),
      addressLine: first.addressLine
    })

    const detail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/reviewCases/${first.reviewCase.id}`,
        headers: opsAuth
      }),
      200
    ).data as ReviewCaseHttpDetail & {
      reviewCase: { recrawlReset: boolean }
    }
    expect(detail.reviewCase.recrawlReset).toBe(true)
    expect(detail.approval.submittedForApprovalAt).toBeNull()
    expect(detail.contributions.length).toBeGreaterThan(1)
  })

  it('opens a cross-source case for one active house and does not write a listing', async () => {
    const addressLine = `Active house ${randomUUID().slice(0, 8)}`
    const adminId = await getAdminUserId(app.prisma)
    const property = await createTestProperty(app.prisma, adminId, {
      status: 'ACTIVE',
      propertyTypeCode: 'OTHER',
      addressLine,
      city: 'Bengaluru',
      stateCode: 'Karnataka',
      countryCode: 'IN',
      propertyFingerprint: computePropertyFingerprint({
        propertyType: 'OTHER',
        address: {
          line1: addressLine,
          city: 'Bengaluru',
          state: 'Karnataka',
          country: 'IN'
        }
      })
    })
    const sourceRecordId = `BN-AW-${randomUUID().slice(0, 8)}`
    await ingestPortalRecord(sourceRecordId, {
      listingHash: '9'.repeat(64),
      auctionHash: '8'.repeat(64),
      addressLine
    })

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, queueDisposition: 'QUEUE' }
    })
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })
    expect(reviewCase.caseType).toBe('CROSS_SOURCE_ENRICHMENT')
    expect(reviewCase.canonicalPropertyId).toBe(property.id)
    expect(
      await app.prisma.sourceListing.count({ where: { sourceRecordId } })
    ).toBe(0)
  })
  it('Issue 29: replaces newer same-source observation and keeps other sources', async () => {
    // 1. A1 arrives
    const addressLine = `Issue 29 test ${randomUUID().slice(0, 8)}`
    const sourceRecordIdA = `SRC-A-${randomUUID().slice(0, 8)}`
    const sourceRecordIdB = `SRC-B-${randomUUID().slice(0, 8)}`

    await ingestPortalRecord(sourceRecordIdA, {
      observedAt: '2026-10-01T10:00:00Z',
      listingHash: 'a1'.repeat(32),
      title: 'A1 title',
      addressLine
    })

    const candidateA1 = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId: sourceRecordIdA, queueDisposition: 'QUEUE' }
    })
    const reviewCaseId = candidateA1.reviewCaseId!
    const reviewCaseBefore = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })

    // 2. Duplicate A1 arrives (exact same hashes, same sourceRecordId)
    await ingestPortalRecord(sourceRecordIdA, {
      observedAt: '2026-10-01T10:00:00Z',
      listingHash: 'a1'.repeat(32),
      title: 'A1 title',
      addressLine
    })

    // 3. B1 arrives - We manually inject a B1 candidate from another source to the same review case
    const sourceB = await app.prisma.source.create({
      data: {
        code: `SRC-B-${randomUUID().slice(0, 8)}`,
        name: 'Source B',
        baseUrl: 'http://b'
      }
    })
    const scraperB = await registerScraper(app, sourceB.id)
    await ingestPortalRecord(
      sourceRecordIdB,
      {
        observedAt: '2026-10-02T10:00:00Z',
        listingHash: 'b1'.repeat(32),
        title: 'B1 title',
        addressLine // SAME addressLine so it matches the case
      },
      scraperB
    )

    // 4. A2 arrives with newer observedAt
    await ingestPortalRecord(sourceRecordIdA, {
      observedAt: '2026-10-05T10:00:00Z', // strictly newer
      listingHash: 'a2'.repeat(32), // different hash
      title: 'A2 title',
      addressLine
    })

    // Assertions
    // A2 should be the only active QUEUE candidate for source A
    const currentACandidates = await app.prisma.ingestionCandidate.findMany({
      where: { sourceRecordId: sourceRecordIdA, queueDisposition: 'QUEUE' }
    })
    expect(currentACandidates).toHaveLength(1)
    expect(currentACandidates[0]?.observedAt.toISOString()).toBe(
      '2026-10-05T10:00:00.000Z'
    ) // A2

    // duplicate A1 and older A1 should be HIDDEN_DUPLICATE
    const hiddenACandidates = await app.prisma.ingestionCandidate.findMany({
      where: {
        sourceRecordId: sourceRecordIdA,
        queueDisposition: 'HIDDEN_DUPLICATE'
      }
    })
    expect(hiddenACandidates).toHaveLength(2)

    // B remains present and QUEUE
    const currentBCandidates = await app.prisma.ingestionCandidate.findMany({
      where: { sourceRecordId: sourceRecordIdB, queueDisposition: 'QUEUE' }
    })
    expect(currentBCandidates).toHaveLength(1)

    // reviewCase version increased
    const reviewCaseAfter = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: reviewCaseId }
    })
    expect(reviewCaseAfter.version).toBeGreaterThan(reviewCaseBefore.version)
  })
})
