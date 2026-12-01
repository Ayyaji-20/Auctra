import { subjectStore } from './caseApprovalState'
import type { ReviewCaseSubject } from '../../src/interfaces/reviewCaseSubject.interface'

import { randomUUID } from 'node:crypto'
import type { TestApp } from './buildTestApp'
import type { ReviewCaseApprovalWorkspaceOut } from '../../src/interfaces/reviewCaseApprovalWorkspace.interface'
import type {
  ReviewCaseDetailOut,
  ReviewCaseApprovalStepOut
} from '../../src/interfaces/reviewCase.interface'
import { canonicalRequestHash } from '../../src/shared/canonicalHash'
import { ingestionRecordSchema } from '../../src/modules/ingestion/contracts/v1/record'
import { reviewSubjectSnapshot } from '../../src/modules/operations/reviewCases/approval/approvalWorkspace'
import {
  sampleRecordFromFixture,
  createTestCrawlRun,
  createBatchData,
  candidateFromRecord
} from './ingestionPersistence'
import { expectSuccessEnvelope } from './envelope'
import { submitReviewCaseForApproval } from './approvalFlow'

export async function createPendingWorkspaceCase(
  app: TestApp,
  stewardAuth: Record<string, string>
) {
  const run = await createTestCrawlRun(app.prisma)
  const batch = await app.prisma.ingestionBatch.create({
    data: createBatchData(run.id)
  })
  const record = structuredClone(sampleRecordFromFixture())
  record.sourceRecordId = `WORKSPACE-${randomUUID()}`
  record.recordKey = `BAANKNET:${record.sourceRecordId}`
  const reviewCase = await app.prisma.reviewCase.create({
    data: {
      reviewSubjectKey: `workspace:${randomUUID()}`,
      caseType: 'CREATE',
      catalogueActionIntent: 'CREATE'
    }
  })
  await app.prisma.ingestionCandidate.create({
    data: {
      ...candidateFromRecord(record, 'DRAFT'),
      batchId: batch.id,
      reviewCaseId: reviewCase.id
    }
  })
  expectSuccessEnvelope(
    await submitReviewCaseForApproval(
      app,
      stewardAuth,
      reviewCase.id,
      reviewCase.version
    ),
    200
  )
  return reviewCase.id
}

export async function initializeWorkspaceSubjects(
  app: TestApp,
  detail: ReviewCaseApprovalWorkspaceOut
) {
  for (const kind of ['PROPERTY', 'AUCTION'] as const) {
    const snapshotData = reviewSubjectSnapshot(
      kind === 'PROPERTY'
        ? detail.mergedDraft.property
        : detail.mergedDraft.auction,
      kind === 'PROPERTY'
        ? [
            ...detail.workspace.documents.property,
            ...detail.workspace.documents.unassigned
          ]
        : detail.workspace.documents.auction
    )
    await subjectStore(app.prisma).create({
      data: {
        reviewCaseId: detail.reviewCase.id,
        cycle: detail.workspace.cycle,
        kind,
        subjectKey: `manual:${randomUUID()}`,
        snapshotData,
        contentHash: canonicalRequestHash(snapshotData)
      }
    })
  }
}

export function workspaceStep(
  groupId = 'legal',
  level = 1
): ReviewCaseApprovalStepOut {
  return {
    id: `step-${groupId}`,
    cycle: 1,
    level,
    groupId,
    name: groupId,
    status: 'PENDING',
    decidedById: null,
    decidedByName: null,
    decidedAt: null,
    reasonNote: null
  }
}

export function workspaceDetail(): ReviewCaseDetailOut {
  const record = ingestionRecordSchema.parse(
    structuredClone(sampleRecordFromFixture())
  )
  record.auction = { ...record.auction, sourceAuctionId: 'auction-123' }
  return {
    reviewCase: {
      id: 'case-1',
      reviewReference: 'REV-000001',
      reviewSubjectKey: 'source:property-1',
      caseType: 'CREATE',
      status: 'OPEN',
      catalogueActionIntent: 'CREATE',
      canonicalPropertyId: null,
      recrawlReset: false,
      awaitingPublish: false,
      version: 3,
      openedAt: '2026-10-01T00:00:00Z',
      closedAt: null,
      fieldSelections: {}
    },
    contributions: [
      {
        candidateId: 'candidate-1',
        sourceId: 'source-1',
        sourceCode: 'BAANKNET',
        sourceUrl: record.sourceUrl,
        version: 2,
        observedAt: record.observedAt,
        status: 'PENDING_APPROVAL',
        queueDisposition: 'QUEUE',
        resolution: null,
        effective: { property: record.property, auction: record.auction }
      }
    ],
    existingCatalogue: { property: null, auction: null, sourceListing: null },
    fieldDiff: { assetClass: [], property: [], auction: [] },
    proposedCatalogueDiff: { assetClass: [], property: [], auction: [] },
    mergedDraft: { property: record.property, auction: record.auction },
    conflicts: [],
    union: { fields: [], conflicts: [] },
    validationErrors: [],
    possibleMatches: [],
    documents: [],
    approval: {
      cycle: 1,
      submittedForApprovalAt: '2026-10-01T00:00:00Z',
      approvalInProgress: true,
      items: [workspaceStep()],
      feedbackItems: [],
      returnedSubjects: [],
      resubmission: null,
      feedback: null
    }
  }
}

export function workspaceSubjects(
  detail = workspaceDetail()
): ReviewCaseSubject[] {
  return (['PROPERTY', 'AUCTION'] as const).map((kind) => {
    const snapshotData = reviewSubjectSnapshot(
      kind === 'PROPERTY'
        ? detail.mergedDraft.property
        : detail.mergedDraft.auction,
      []
    )
    return {
      id: `subject-${kind}`,
      reviewCaseId: detail.reviewCase.id,
      cycle: detail.approval.cycle,
      kind,
      subjectKey: `source:${kind}`,
      status: 'PENDING',
      revision: 1,
      snapshotData,
      contentHash: canonicalRequestHash(snapshotData),
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-01T00:00:00Z')
    }
  })
}
