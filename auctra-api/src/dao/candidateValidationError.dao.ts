import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

export async function deleteCandidateValidationErrors(
  db: DbClient,
  candidateId: string
) {
  return db.candidateValidationError.deleteMany({ where: { candidateId } })
}

export async function createCandidateValidationErrors(
  db: DbClient,
  data: Prisma.CandidateValidationErrorCreateManyInput[]
) {
  return db.candidateValidationError.createMany({ data })
}
