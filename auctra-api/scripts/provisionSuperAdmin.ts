import { PrismaClient } from '@prisma/client'
import { provisionSuperAdmin } from '../src/modules/access/superAdmin'

const prisma = new PrismaClient()

async function main(): Promise<void> {
  const email = process.env.PROVISION_ADMIN_EMAIL?.trim() ?? ''
  const password = process.env.PROVISION_ADMIN_PASSWORD ?? ''
  if (!email || !password) {
    throw new Error(
      'Set PROVISION_ADMIN_EMAIL and PROVISION_ADMIN_PASSWORD. This command does not use a repository password.'
    )
  }

  const result = await provisionSuperAdmin(prisma, {
    email,
    password,
    displayName: process.env.PROVISION_ADMIN_DISPLAY_NAME,
    nodeEnv: process.env.NODE_ENV ?? 'development',
    confirm: process.env.PROVISION_ADMIN_CONFIRM === 'true'
  })

  if (result === 'unchanged') {
    console.log(
      'Administrator already exists. Password, status, and membership were left unchanged.'
    )
    return
  }
  console.log(
    'Provisioned a new administrator. Store the password outside the repository.'
  )
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
