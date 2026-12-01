import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { loginAsAdminHeader } from '../helpers/authSession'
import { loginAsGroup } from '../helpers/rbac'
import { expectSuccessEnvelope } from '../helpers/envelope'
import { getBaanknetSourceId } from '../helpers/cataloguePersistence'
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

const runStartFixture = JSON.parse(
  fs.readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/run-start.valid-targeted.json'
    ),
    'utf8'
  )
)

const batchSingleFixture = JSON.parse(
  fs.readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/batch.valid-single-record.json'
    ),
    'utf8'
  )
)

async function startCrawlRun(app: TestApp, scraper: RegisteredScraper) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/ingestion/runs',
    headers: {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': randomUUID()
    },
    payload: {
      ...runStartFixture,
      clientRunId: randomUUID()
    }
  })
  const body = expectSuccessEnvelope(response, 201)
  return body.data as { crawlRunId: string }
}

async function submitBatch(
  app: TestApp,
  scraper: RegisteredScraper,
  crawlRunId: string,
  sourceRecordId: string
) {
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
    headers: {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
      'idempotency-key': randomUUID()
    },
    payload: {
      ...batchSingleFixture,
      batchId: `batch-sa-${randomUUID().slice(0, 8)}`,
      records: [
        {
          ...batchSingleFixture.records[0],
          recordKey: `BAANKNET:${sourceRecordId}`,
          sourceRecordId,
          // Cross-source matching groups by address; keep each test in its own case.
          property: {
            ...batchSingleFixture.records[0].property,
            address: {
              ...batchSingleFixture.records[0].property.address,
              line1: `source address ${sourceRecordId}`
            }
          }
        }
      ]
    }
  })
  expectSuccessEnvelope(response, 201)
}

describe('Super Admin approval workflow bypass', () => {
  let app!: TestApp
  let scraper!: RegisteredScraper
  let adminAuth!: Record<string, string>
  let opsAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminAuth = await loginAsAdminHeader(app)
    opsAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    const baanknetSourceId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetSourceId)
  })

  afterAll(async () => {
    await app.close()
  })

  async function ingestPendingCandidate(
    sourceRecordId = `BN-SA-${randomUUID().slice(0, 8)}`
  ) {
    const { crawlRunId } = await startCrawlRun(app, scraper)
    await submitBatch(app, scraper, crawlRunId, sourceRecordId)
    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' }
    })
    return { candidate, sourceRecordId }
  }

  it('allows Super Admin to view all approval inbox cases without being in approver groups', async () => {
    const { candidate } = await ingestPendingCandidate()
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })

    // Submit for approval as ops
    const submitted = await submitReviewCaseForApproval(
      app,
      opsAuth,
      reviewCase.id,
      reviewCase.version
    )
    expectSuccessEnvelope(submitted, 200)

    // Super admin queries approval inbox
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/operations/reviewCases?inbox=approval',
      headers: adminAuth
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      items: Array<{ reviewCaseId: string }>
      total: number
    }

    expect(data.total).toBeGreaterThan(0)
    const found = data.items.some((item) => item.reviewCaseId === reviewCase.id)
    expect(found).toBe(true)
  })

  it('allows Super Admin to approve review case steps across all levels directly', async () => {
    const { candidate } = await ingestPendingCandidate()
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })

    // 1. Submit for approval
    const submitted = await submitReviewCaseForApproval(
      app,
      opsAuth,
      reviewCase.id,
      reviewCase.version
    )
    const submittedDetail = expectSuccessEnvelope(submitted, 200)
      .data as ReviewCaseHttpDetail
    let currentVersion = submittedDetail.reviewCase.version

    // 2. Fetch steps for cycle 1 to get groupIds for Legal and Bank
    const steps = await app.prisma.reviewCaseApprovalStep.findMany({
      where: { reviewCaseId: reviewCase.id, cycle: 1 },
      include: { group: true }
    })
    const legalStep = steps.find((s) => s.group.name === 'Legal')!
    const bankStep = steps.find((s) => s.group.name === 'Bank')!
    const financeStep = steps.find((s) => s.group.name === 'Finance')!
    expect(legalStep).toBeDefined()
    expect(bankStep).toBeDefined()
    expect(financeStep).toBeDefined()

    // 3. Level 1: Both Legal and Bank are pending. Super admin passes groupId to approve Legal.
    const legalDecision = await decideReviewCaseStep(
      app,
      adminAuth,
      reviewCase.id,
      {
        version: currentVersion,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED',
        groupId: legalStep.groupId
      }
    )
    const legalDetail = expectSuccessEnvelope(legalDecision, 200)
      .data as ReviewCaseHttpDetail
    currentVersion = legalDetail.reviewCase.version

    // 4. Level 1: Only Bank is now pending. Super admin can approve directly even without passing groupId!
    const bankDecision = await decideReviewCaseStep(
      app,
      adminAuth,
      reviewCase.id,
      {
        version: currentVersion,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }
    )
    const bankDetail = expectSuccessEnvelope(bankDecision, 200)
      .data as ReviewCaseHttpDetail
    currentVersion = bankDetail.reviewCase.version

    // 5. Level 2: Only Finance is now pending. Super admin approves without groupId.
    const financeDecision = await decideReviewCaseStep(
      app,
      adminAuth,
      reviewCase.id,
      {
        version: currentVersion,
        decision: 'APPROVE',
        reasonCode: 'DATA_REVIEWED'
      }
    )
    const finalDetail = expectSuccessEnvelope(financeDecision, 200)
      .data as ReviewCaseHttpDetail

    // 6. Case should now be fully APPROVED!
    expect(finalDetail.reviewCase.status).toBe('APPROVED')
    expect(
      finalDetail.approval.items.every((item) => item.status === 'APPROVED')
    ).toBe(true)
  })
})
