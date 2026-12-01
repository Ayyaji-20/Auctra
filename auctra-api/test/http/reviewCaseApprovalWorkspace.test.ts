import { subjectStore } from '../helpers/caseApprovalState'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ReviewCaseApprovalWorkspaceOut } from '../../src/interfaces/reviewCaseApprovalWorkspace.interface'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { loginAsAdminHeader } from '../helpers/authSession'
import { loginAsGroup } from '../helpers/rbac'
import {
  createPendingWorkspaceCase,
  initializeWorkspaceSubjects
} from '../helpers/approvalWorkspace'
import { expectSuccessEnvelope } from '../helpers/envelope'

describe('read-only shared approval workspace HTTP API', () => {
  let app: TestApp
  let adminAuth: Record<string, string>
  let stewardAuth: Record<string, string>
  let publisherAuth: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminAuth = await loginAsAdminHeader(app)
    stewardAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
  })

  afterAll(async () => {
    await app.close()
  })

  async function createPendingCase() {
    return createPendingWorkspaceCase(app, stewardAuth)
  }

  function get(id: string, auth = adminAuth) {
    return app.inject({
      method: 'GET',
      url: `/api/v1/operations/reviewCases/${id}/approval-workspace`,
      headers: auth
    })
  }

  it('requires review permission and validates case IDs', async () => {
    expect((await get(randomUUID(), {})).statusCode).toBe(401)
    expect((await get(randomUUID(), publisherAuth)).statusCode).toBe(403)
    expect((await get('invalid')).statusCode).toBe(400)
    expect((await get(randomUUID())).statusCode).toBe(404)
  })

  it('returns a shared legacy workspace without creating subjects or changing duplicate flags', async () => {
    const id = await createPendingCase()
    const otherId = await createPendingCase()
    const before = await app.prisma.reviewCase.findMany({
      where: { id: { in: [id, otherId] } },
      orderBy: { id: 'asc' },
      include: { candidates: true, approvalSteps: true }
    })
    const auditsBefore = await app.prisma.auditEvent.count()
    const first = expectSuccessEnvelope(await get(id), 200)
      .data as ReviewCaseApprovalWorkspaceOut
    const second = expectSuccessEnvelope(await get(id), 200)
      .data as ReviewCaseApprovalWorkspaceOut
    expect(first.mergedDraft.property).toBeDefined()
    expect(first.mergedDraft.auction).toBeDefined()
    expect(first.reviewCase.hasPossibleDuplicate).toBe(true)
    expect(first.workspace).toEqual(second.workspace)
    expect(first.workspace.subjects.property.status).toBe('UNKNOWN')
    expect(first.workspace.subjects.auction.status).toBe('UNKNOWN')
    expect(first.workspace.actions.approvePair.blockers).toContain(
      'SUBJECTS_NOT_INITIALIZED'
    )
    expect(
      await app.prisma.reviewCase.findMany({
        where: { id: { in: [id, otherId] } },
        orderBy: { id: 'asc' },
        include: { candidates: true, approvalSteps: true }
      })
    ).toEqual(before)
    expect(await app.prisma.auditEvent.count()).toBe(auditsBefore)
  })

  it('returns recorded subjects and actor-specific eligibility without recording a decision', async () => {
    const id = await createPendingCase()
    const initial = expectSuccessEnvelope(await get(id), 200)
      .data as ReviewCaseApprovalWorkspaceOut
    await initializeWorkspaceSubjects(app, initial)
    const admin = expectSuccessEnvelope(await get(id), 200)
      .data as ReviewCaseApprovalWorkspaceOut
    const steward = expectSuccessEnvelope(await get(id, stewardAuth), 200)
      .data as ReviewCaseApprovalWorkspaceOut
    expect(admin.workspace.subjects.property.status).toBe('PENDING')
    expect(admin.workspace.subjects.auction.matchesCurrentDraft).toBe(true)
    expect(admin.workspace.actions.approvePair.eligible).toBe(true)
    expect(admin.workspace.signoffs.eligibleGroupIds.length).toBeGreaterThan(0)
    expect(steward.workspace.actions.approvePair.blockers).toContain(
      'NO_APPROVE_PERMISSION'
    )
    expect(steward.workspace.actions.edit.eligible).toBe(false)
    expect(admin.workspace.signoffs.completed).toBe(0)
    expect(
      await subjectStore(app.prisma).count({
        where: { reviewCaseId: id, status: 'APPROVED' }
      })
    ).toBe(0)
  })
})
