import type { ApprovalSignoff } from '@prisma/client'
import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'

export function pairSubjectReferences(subjects: ReviewCaseSubject[]) {
  const reference = (kind: 'PROPERTY' | 'AUCTION') => {
    const subject = subjects.find((item) => item.kind === kind)!
    return {
      id: subject.id,
      revision: subject.revision,
      contentHash: subject.contentHash
    }
  }
  return { property: reference('PROPERTY'), auction: reference('AUCTION') }
}

/** Sign-off columns naming the pair a step reviewed. */
export function signoffSubjectColumns(subjects: ReviewCaseSubject[]) {
  const { property, auction } = pairSubjectReferences(subjects)
  return {
    propertySubjectId: property.id,
    propertyRevision: property.revision,
    propertyContentHash: property.contentHash,
    auctionSubjectId: auction.id,
    auctionRevision: auction.revision,
    auctionContentHash: auction.contentHash
  }
}

type SignedStep = { id: string; version: number; cycle: number }

/** The sign-off recorded for this step at its current version, if any. */
export function signoffForStep(
  signoffs: ApprovalSignoff[],
  step: SignedStep
): ApprovalSignoff | undefined {
  return signoffs.find(
    (item) =>
      item.stepId === step.id &&
      item.cycle === step.cycle &&
      item.stepVersion === step.version
  )
}

/** True when the step approved this subject directly (not carried forward). */
export function signoffApprovesKind(
  signoff: ApprovalSignoff | undefined,
  kind: ReviewCaseSubject['kind']
): boolean {
  if (signoff?.kind !== 'APPROVED') return false
  return kind === 'PROPERTY'
    ? signoff.approvesProperty
    : signoff.approvesAuction
}

export function currentPairStepIds(
  steps: Array<SignedStep & { status: string }>,
  subjects: ReviewCaseSubject[],
  signoffs: ApprovalSignoff[]
): string[] {
  if (
    !subjects.some((item) => item.kind === 'PROPERTY') ||
    !subjects.some((item) => item.kind === 'AUCTION')
  )
    return []
  const current = signoffSubjectColumns(subjects)
  return steps
    .filter((step) => {
      if (step.status !== 'APPROVED') return false
      const signoff = signoffForStep(signoffs, step)
      return (
        signoff !== undefined &&
        signoff.propertySubjectId === current.propertySubjectId &&
        signoff.propertyRevision === current.propertyRevision &&
        signoff.propertyContentHash === current.propertyContentHash &&
        signoff.auctionSubjectId === current.auctionSubjectId &&
        signoff.auctionRevision === current.auctionRevision &&
        signoff.auctionContentHash === current.auctionContentHash
      )
    })
    .map((step) => step.id)
}

export function stepsForCurrentPair<T extends { id: string; status: string }>(
  steps: T[],
  currentIds: string[]
): T[] {
  const current = new Set(currentIds)
  return steps.map((step) =>
    step.status === 'APPROVED' && !current.has(step.id)
      ? { ...step, status: 'PENDING' }
      : step
  )
}
