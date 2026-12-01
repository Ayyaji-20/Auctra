import type { PrismaClient } from '@prisma/client'
import { PERMISSION_CATALOG } from './permissions'

// this is sync the permission catalog to the database enum is source of truth
export async function syncPermissions(prisma: PrismaClient): Promise<number> {
  for (const entry of PERMISSION_CATALOG) {
    await prisma.permission.upsert({
      where: { code: entry.code },
      update: { description: entry.description },
      create: { code: entry.code, description: entry.description }
    })
  }
  return PERMISSION_CATALOG.length
}
