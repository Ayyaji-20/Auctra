import type { DbClient } from '../infra/db'

export async function findPermissionById(db: DbClient, id: string) {
  return db.permission.findUnique({ where: { id } })
}

export async function findPermissionByCode(db: DbClient, code: string) {
  return db.permission.findUnique({ where: { code } })
}

export async function findPermissionsByCodes(db: DbClient, codes: string[]) {
  return db.permission.findMany({
    where: { code: { in: codes } }
  })
}
