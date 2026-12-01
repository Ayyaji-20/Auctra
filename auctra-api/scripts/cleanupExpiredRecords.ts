import { PrismaClient } from '@prisma/client'
import { deleteExpiredRecords } from '../src/modules/maintenance/expiredRecords.service'

const prisma = new PrismaClient()

async function main(): Promise<void> {
  const deleted = await deleteExpiredRecords(prisma)
  console.table(deleted)
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
