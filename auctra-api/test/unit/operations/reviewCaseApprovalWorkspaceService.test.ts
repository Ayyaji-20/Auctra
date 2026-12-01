import type { FastifyInstance } from 'fastify'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getReviewCaseApprovalWorkspace } from '../../../src/modules/operations/reviewCases/approval/reviewCaseApprovalWorkspace.service'
import { getReviewCaseDetail } from '../../../src/modules/operations/reviewCases/reviewCaseDetail.service'
import { findReviewCaseSubjectsForCycle } from '../../../src/dao/reviewCaseSubject.dao'
import { findReviewCaseApprovalVersion } from '../../../src/dao/reviewCase.dao'
import { findActiveGroupsForUser } from '../../../src/dao/userGroupMember.dao'
import {
  workspaceDetail,
  workspaceSubjects
} from '../../helpers/approvalWorkspace'

vi.mock(
  '../../../src/modules/operations/reviewCases/reviewCaseDetail.service',
  () => ({ getReviewCaseDetail: vi.fn() })
)
vi.mock('../../../src/dao/reviewCaseSubject.dao', () => ({
  findReviewCaseSubjectsForCycle: vi.fn()
}))
vi.mock('../../../src/dao/reviewCase.dao', () => ({
  findReviewCaseApprovalVersion: vi.fn()
}))
vi.mock('../../../src/dao/userGroupMember.dao', () => ({
  findActiveGroupsForUser: vi.fn()
}))
vi.mock('../../../src/dao/reviewCaseApprovalStep.dao', () => ({
  findReviewCaseApprovalStepsForCycle: vi.fn().mockResolvedValue([])
}))
vi.mock('../../../src/dao/approvalSignoff.dao', () => ({
  findRetainedApprovals: vi.fn().mockResolvedValue([]),
  findApprovalSignoffs: vi.fn().mockResolvedValue([])
}))

describe('approval workspace read consistency', () => {
  const app = { prisma: {} } as FastifyInstance
  const actor = {
    userId: 'actor-1',
    canReview: false,
    canApprove: true,
    isSuperAdmin: true
  }

  beforeEach(() => {
    vi.clearAllMocks()
    const detail = workspaceDetail()
    vi.mocked(getReviewCaseDetail).mockResolvedValue(detail)
    vi.mocked(findReviewCaseSubjectsForCycle).mockResolvedValue(
      workspaceSubjects(detail)
    )
    vi.mocked(findActiveGroupsForUser).mockResolvedValue([])
    vi.mocked(findReviewCaseApprovalVersion).mockResolvedValue({
      version: 3,
      approvalCycle: 1
    })
  })

  it('uses only the current cycle', async () => {
    const result = await getReviewCaseApprovalWorkspace(app, 'case-1', actor)
    expect(getReviewCaseDetail).toHaveBeenCalledWith(app, 'case-1')
    expect(findReviewCaseSubjectsForCycle).toHaveBeenCalledWith(
      app.prisma,
      'case-1',
      1
    )
    expect(result.workspace.caseVersion).toBe(3)
  })

  it.each([
    { version: 4, approvalCycle: 1 },
    { version: 3, approvalCycle: 2 },
    null
  ])(
    'rejects a case changed or removed during the read: %j',
    async (current) => {
      vi.mocked(findReviewCaseApprovalVersion).mockResolvedValue(current)
      await expect(
        getReviewCaseApprovalWorkspace(app, 'case-1', actor)
      ).rejects.toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT' })
    }
  )
})
