import type { ApprovalSignoff } from '@prisma/client'
import type { ReviewCaseSubject } from '../../../src/interfaces/reviewCaseSubject.interface'
import { randomUUID } from 'node:crypto'

import { describe, expect, it } from 'vitest'
import {
  currentPairStepIds,
  signoffApprovesKind,
  signoffSubjectColumns,
  stepsForCurrentPair
} from '../../../src/modules/operations/reviewCases/approval/pairApprovalEvidence'
import { workspaceSubjects } from '../../helpers/approvalWorkspace'

function fixture() {
  const subjects: ReviewCaseSubject[] = workspaceSubjects().map((item) => ({
    ...item,
    id: randomUUID()
  }))
  const steps = [{ id: randomUUID(), version: 2, cycle: 1, status: 'APPROVED' }]
  const evidence: ApprovalSignoff[] = [
    {
      id: randomUUID(),
      reviewCaseId: randomUUID(),
      stepId: steps[0]!.id,
      cycle: 1,
      stepVersion: 2,
      kind: 'APPROVED',
      approvesProperty: true,
      approvesAuction: false,
      actorUserId: randomUUID(),
      createdAt: new Date(),
      ...signoffSubjectColumns(subjects)
    }
  ]
  return { subjects, steps, evidence }
}
describe('paired sign-off evidence', () => {
  it('verifies both exact subject revisions and the current sign-off version', () => {
    const { subjects, steps, evidence } = fixture()
    expect(currentPairStepIds(steps, subjects, evidence)).toEqual([
      steps[0]!.id
    ])
  })
  it.each(['revision', 'contentHash', 'id'] as const)(
    'does not carry sign-off over a changed subject %s',
    (field) => {
      const { subjects, steps, evidence } = fixture()
      if (field === 'revision') subjects[1]!.revision++
      else subjects[1]![field] = field === 'id' ? randomUUID() : 'c'.repeat(64)
      expect(currentPairStepIds(steps, subjects, evidence)).toEqual([])
    }
  )
  it('rejects missing, other-step, wrong-cycle and overwritten step evidence', () => {
    const { subjects, steps, evidence } = fixture()
    expect(currentPairStepIds(steps, [], evidence)).toEqual([])
    expect(currentPairStepIds(steps, subjects, [])).toEqual([])
    expect(
      currentPairStepIds(steps, subjects, [
        { ...evidence[0]!, stepId: randomUUID() }
      ])
    ).toEqual([])
    expect(
      currentPairStepIds([{ ...steps[0]!, version: 3 }], subjects, evidence)
    ).toEqual([])
    expect(
      currentPairStepIds([{ ...steps[0]!, cycle: 2 }], subjects, evidence)
    ).toEqual([])
  })
  it('treats unverifiable sign-offs as pending for eligibility without rewriting history', () => {
    const steps = [
      { id: 'old', status: 'APPROVED' },
      { id: 'current', status: 'APPROVED' },
      { id: 'later', status: 'BLOCKED' }
    ]
    expect(
      stepsForCurrentPair(steps, ['current']).map((item) => item.status)
    ).toEqual(['PENDING', 'APPROVED', 'BLOCKED'])
    expect(steps[0]!.status).toBe('APPROVED')
  })

  it('uses the exact step version whatever order the sign-offs come in', () => {
    const { subjects, steps, evidence } = fixture()
    const historical = { ...evidence[0]!, id: randomUUID(), stepVersion: 1 }
    expect(
      currentPairStepIds(steps, subjects, [historical, ...evidence])
    ).toEqual([steps[0]!.id])
    expect(
      currentPairStepIds(steps, subjects, [...evidence, historical])
    ).toEqual([steps[0]!.id])
  })

  it('counts only direct approvals of the given subject', () => {
    const { evidence } = fixture()
    const signoff = evidence[0]!
    expect(signoffApprovesKind(signoff, 'PROPERTY')).toBe(true)
    expect(signoffApprovesKind(signoff, 'AUCTION')).toBe(false)
    expect(
      signoffApprovesKind({ ...signoff, kind: 'CARRIED_FORWARD' }, 'PROPERTY')
    ).toBe(false)
    expect(signoffApprovesKind(undefined, 'PROPERTY')).toBe(false)
  })
})
