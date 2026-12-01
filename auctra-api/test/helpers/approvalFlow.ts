import type { TestApp } from './buildTestApp'
import { expectSuccessEnvelope } from './envelope'

export type ReviewCaseHttpDetail = {
  reviewCase: {
    id: string
    version: number
    status: string
    canonicalPropertyId: string | null
  }
  contributions: Array<{ candidateId: string; status: string }>
  approval: {
    cycle: number
    submittedForApprovalAt: string | null
    approvalInProgress?: boolean
    items: Array<{
      name: string
      status: string
      level: number
    }>
  }
}

export async function submitReviewCaseForApproval(
  app: TestApp,
  auth: Record<string, string>,
  reviewCaseId: string,
  version: number
) {
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/operations/reviewCases/${reviewCaseId}/submit`,
    headers: { ...auth, 'content-type': 'application/json' },
    payload: { version }
  })
  return response
}

export async function decideReviewCaseStep(
  app: TestApp,
  auth: Record<string, string>,
  reviewCaseId: string,
  payload: Record<string, unknown>
) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/operations/reviewCases/${reviewCaseId}/decisions`,
    headers: { ...auth, 'content-type': 'application/json' },
    payload
  })
}

export async function approveThroughSeededWorkflow(
  app: TestApp,
  input: {
    reviewCaseId: string
    version: number
    opsAuth: Record<string, string>
    legalAuth: Record<string, string>
    bankAuth: Record<string, string>
    financeAuth: Record<string, string>
    documents?: Array<{ checksumSha256: string; isPublic: boolean }>
    propertyId?: string
  }
): Promise<ReviewCaseHttpDetail> {
  const submitted = await submitReviewCaseForApproval(
    app,
    input.opsAuth,
    input.reviewCaseId,
    input.version
  )
  const submittedBody = expectSuccessEnvelope(submitted, 200)
  const submittedDetail = submittedBody.data as ReviewCaseHttpDetail
  const version = submittedDetail.reviewCase.version

  expectSuccessEnvelope(
    await decideReviewCaseStep(app, input.legalAuth, input.reviewCaseId, {
      version,
      decision: 'APPROVE',
      reasonCode: 'DATA_REVIEWED'
    }),
    200
  )
  expectSuccessEnvelope(
    await decideReviewCaseStep(app, input.bankAuth, input.reviewCaseId, {
      version,
      decision: 'APPROVE',
      reasonCode: 'DATA_REVIEWED'
    }),
    200
  )

  const last = await decideReviewCaseStep(
    app,
    input.financeAuth,
    input.reviewCaseId,
    {
      version,
      decision: 'APPROVE',
      reasonCode: 'DATA_REVIEWED',
      ...(input.propertyId ? { propertyId: input.propertyId } : {}),
      ...(input.documents ? { documents: input.documents } : {})
    }
  )
  const lastBody = expectSuccessEnvelope(last, 200)
  return lastBody.data as ReviewCaseHttpDetail
}
