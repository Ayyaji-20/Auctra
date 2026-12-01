import { expect } from 'vitest'
import type { InjectPayload } from 'light-my-request'
import type { buildTestApp } from './buildTestApp'
import { loadFixtureById } from '../unit/ingestion/v1/helpers'
import { expectSuccessEnvelope, type TestResponse } from './envelope'
import type { BatchResponseData } from '../../src/modules/ingestion/contracts/v1/batch'
import type { CrawlRunDetailOut } from '../../src/interfaces/ingestionQuery.interface'

export type JointTestApp = Awaited<ReturnType<typeof buildTestApp>>

type TestInjectResponse = TestResponse

export function loadManifestFixture<
  T extends Record<string, unknown> = Record<string, unknown>
>(fixtureId: string): T {
  return loadFixtureById(fixtureId) as T
}

export async function postIngestion(
  app: JointTestApp,
  path: string,
  options: {
    bearer?: Record<string, string>
    idempotencyKey?: string
    payload?: unknown
    method?: 'POST' | 'GET'
  }
): Promise<TestInjectResponse> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...options.bearer
  }
  if (options.idempotencyKey) {
    headers['idempotency-key'] = options.idempotencyKey
  }
  const response = await app.inject({
    method: options.method ?? 'POST',
    url: path,
    headers,
    payload: options.payload as InjectPayload | undefined
  })
  return response as TestInjectResponse
}

export async function assertRunCounts(
  app: JointTestApp,
  crawlRunId: string,
  expected: {
    lastSequence?: number
    receivedCount?: number
    validCount?: number
    invalidCount?: number
    status?: string
  }
) {
  const run = await app.prisma.crawlRun.findUniqueOrThrow({
    where: { id: crawlRunId }
  })
  if (expected.lastSequence !== undefined) {
    expect(run.lastSequence).toBe(expected.lastSequence)
  }
  if (expected.receivedCount !== undefined) {
    expect(run.receivedCount).toBe(expected.receivedCount)
  }
  if (expected.validCount !== undefined) {
    expect(run.validCount).toBe(expected.validCount)
  }
  if (expected.invalidCount !== undefined) {
    expect(run.invalidCount).toBe(expected.invalidCount)
  }
  if (expected.status !== undefined) {
    expect(run.status).toBe(expected.status)
  }
}

export async function assertTableCounts(
  app: JointTestApp,
  crawlRunId: string,
  expected: {
    batches?: number
    candidates?: number
    batchId?: string
  }
) {
  if (expected.batches !== undefined) {
    const where: Record<string, unknown> = { crawlRunId }
    if (expected.batchId) {
      where.batchId = expected.batchId
    }
    const batchCount = await app.prisma.ingestionBatch.count({ where })
    expect(batchCount).toBe(expected.batches)
  }
  if (expected.candidates !== undefined) {
    const candidateCount = await app.prisma.ingestionCandidate.count({
      where: { batch: { crawlRunId } }
    })
    expect(candidateCount).toBe(expected.candidates)
  }
}

export async function snapshotReconciliation(
  app: JointTestApp,
  crawlRunId: string,
  bearer: Record<string, string>
) {
  const response = await postIngestion(
    app,
    `/api/v1/ingestion/runs/${crawlRunId}`,
    { bearer, method: 'GET' }
  )
  const body = expectSuccessEnvelope(response, 200)
  const detail = body.data as CrawlRunDetailOut
  expect(detail.reconciliation.countersMatch).toBe(true)
  return detail
}

export function batchResponseData(body: { data: unknown }): BatchResponseData {
  return body.data as BatchResponseData
}
