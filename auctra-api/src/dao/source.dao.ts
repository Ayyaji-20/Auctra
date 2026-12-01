import type { DbClient } from '../infra/db'

export async function findManySources(db: DbClient) {
  return db.source.findMany({
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
  })
}

export async function findSourceById(db: DbClient, id: string) {
  return db.source.findUnique({ where: { id } })
}

export async function createSource(
  db: DbClient,
  data: {
    code: string
    name: string
    baseUrl: string
    description: string | null
    createdById: string
    updatedById: string
  }
) {
  return db.source.create({ data })
}

export async function updateSourceStatusByIdVersionFrom(
  db: DbClient,
  id: string,
  version: number,
  from: 'ACTIVE' | 'DISABLED',
  to: 'ACTIVE' | 'DISABLED',
  updatedById: string
) {
  return db.source.updateMany({
    where: { id, version, status: from },
    data: {
      status: to,
      version: { increment: 1 },
      updatedById
    }
  })
}
