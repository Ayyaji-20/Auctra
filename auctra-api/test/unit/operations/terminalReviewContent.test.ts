import { describe, expect, it } from 'vitest'
import { terminalReviewContent } from '../../../src/modules/operations/reviewCases/approval/terminalReviewContent'
import {
  workspaceDetail,
  workspaceSubjects
} from '../../helpers/approvalWorkspace'

describe('completed paired review content', () => {
  it('retains rejected pair details after the case is closed without treating them as approved', () => {
    const detail = workspaceDetail()
    const subjects = workspaceSubjects(detail).map((item) => ({
      ...item,
      status: 'REJECTED' as const
    }))
    const reviewed = structuredClone(detail.mergedDraft)
    detail.reviewCase.status = 'REJECTED'
    detail.mergedDraft = {}
    expect(terminalReviewContent(detail, subjects).mergedDraft).toEqual(
      reviewed
    )
    expect(
      terminalReviewContent(
        detail,
        subjects.map((item) => ({ ...item, status: 'PENDING' as const }))
      )
    ).toBe(detail)
  })
  it('restores approved review snapshots after queue contributions have been resolved', () => {
    const detail = workspaceDetail()
    const subjects = workspaceSubjects(detail).map((item) => ({
      ...item,
      status: 'APPROVED' as const
    }))
    const reviewed = structuredClone(detail.mergedDraft)
    detail.reviewCase.status = 'APPROVED'
    detail.mergedDraft = {}
    const result = terminalReviewContent(detail, subjects)
    expect(result.mergedDraft).toEqual(reviewed)
    expect(detail.mergedDraft).toEqual({})
  })

  it('does not override current draft content while approval is in progress', () => {
    const detail = workspaceDetail()
    expect(terminalReviewContent(detail, workspaceSubjects(detail))).toBe(
      detail
    )
  })

  it.each(['missing', 'corrupt', 'wrongCycle', 'pending'] as const)(
    'never reconstructs completed content from %s evidence',
    (kind) => {
      const detail = workspaceDetail()
      const subjects = workspaceSubjects(detail).map((item) => ({
        ...item,
        status: 'APPROVED' as const
      }))
      detail.reviewCase.status = 'APPROVED'
      detail.mergedDraft = {}
      if (kind === 'missing') subjects.pop()
      if (kind === 'corrupt') subjects[0]!.contentHash = 'f'.repeat(64)
      if (kind === 'wrongCycle') subjects[0]!.cycle++
      if (kind === 'pending')
        return expect(
          terminalReviewContent(detail, workspaceSubjects(detail))
        ).toBe(detail)
      expect(terminalReviewContent(detail, subjects)).toBe(detail)
    }
  )
})
