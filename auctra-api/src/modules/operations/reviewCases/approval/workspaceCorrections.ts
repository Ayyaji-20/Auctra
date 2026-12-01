import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'
import type { Prisma } from '@prisma/client'
import type { EffectiveRecord } from '../../../../schemas/effectiveRecord'
import { ConflictError } from '../../../../http/errors'
import { canonicalRequestHash } from '../../../../shared/canonicalHash'
import { isPlainObject } from '../../../../shared/objects'
import type { ReviewCaseWorkspaceSaveBody } from '../../../../schemas/reviewCaseWorkspaceSave'
import {
  valueAtPath,
  type CorrectionFieldChange
} from '../../candidates/candidateEffectiveData'
import { flattenPaths } from '../candidateUnion'

export function selectionsForWorkspaceCorrections(
  existing: Record<string, unknown>,
  before: EffectiveRecord,
  changes: CorrectionFieldChange[]
): Prisma.InputJsonObject {
  const selections = { ...existing }
  for (const change of changes) {
    for (const key of Object.keys(selections)) {
      if (change.path.startsWith(`${key}.`)) {
        const resolved = valueAtPath(before, key)
        if (!isPlainObject(resolved)) {
          throw new ConflictError(
            'Cannot edit inside an unresolved parent selection',
            'REVIEW_CASE_SELECTION_CONFLICT'
          )
        }
        delete selections[key]
        for (const field of flattenPaths(resolved, key))
          selections[field.path] = field.value
      } else if (key === change.path || key.startsWith(`${change.path}.`)) {
        delete selections[key]
      }
    }
    for (const field of flattenPaths(change.after, change.path))
      selections[field.path] = field.value
  }
  return selections as Prisma.InputJsonObject
}

export function assertWorkspaceSubject(
  subject: ReviewCaseSubject | undefined,
  input: Pick<ReviewCaseWorkspaceSaveBody, 'subjectId' | 'subjectRevision'>,
  options: { allowReturned?: boolean; allowApproved?: boolean } = {}
) {
  if (!subject && input.subjectId === null && input.subjectRevision === null)
    return
  if (
    !subject ||
    subject.id !== input.subjectId ||
    subject.revision !== input.subjectRevision
  ) {
    throw new ConflictError(
      'Review subject version conflict',
      'VERSION_CONFLICT'
    )
  }
  if (
    subject.status !== 'PENDING' &&
    !(options.allowReturned && subject.status === 'CHANGES_REQUESTED') &&
    !(options.allowApproved && subject.status === 'APPROVED')
  ) {
    throw new ConflictError(
      'Review subject is not pending',
      'REVIEW_CASE_SUBJECT_NOT_PENDING'
    )
  }
  if (canonicalRequestHash(subject.snapshotData) !== subject.contentHash) {
    throw new ConflictError(
      'Review subject snapshot is inconsistent',
      'REVIEW_CASE_SUBJECT_CONTENT_CONFLICT'
    )
  }
}
