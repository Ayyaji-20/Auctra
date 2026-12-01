import { PrismaClient } from '@prisma/client'
import { syncPermissions } from '../src/modules/access/syncPermissions'

const prisma = new PrismaClient()

async function main(): Promise<void> {
  const count = await syncPermissions(prisma)
  console.log('Synced %d permissions from catalog', count)
}

main()
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
