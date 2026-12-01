import { PrismaClient } from '@prisma/client'
import { hashSecret } from '../src/lib/scraperCredential'
import { deriveCodeFromName } from '../src/modules/access/deriveCode'
import { Permission } from '../src/modules/access/permissions'
import { bootstrapSuperAdmin } from '../src/modules/access/superAdmin'
import { syncPermissions } from '../src/modules/access/syncPermissions'
import { SUPER_ADMIN_EMAIL } from '../src/modules/access/superAdmin'

const prisma = new PrismaClient()

const OPERATOR_PASSWORD =
  process.env.SEED_OPERATOR_PASSWORD?.trim() || 'TestAdminPass123!'

async function upsertGroup(
  name: string,
  permissions: Permission[],
  permissionIdByCode: Map<string, string>
) {
  const code = deriveCodeFromName(name)
  const group = await prisma.userGroup.upsert({
    where: { code },
    update: { name },
    create: { code, name }
  })

  for (const permission of permissions) {
    const permissionId = permissionIdByCode.get(permission)
    if (!permissionId) {
      throw new Error(`Missing permission ${permission}`)
    }
    await prisma.userGroupPermission.upsert({
      where: { groupId_permissionId: { groupId: group.id, permissionId } },
      update: {},
      create: { groupId: group.id, permissionId }
    })
  }

  return group
}

async function upsertUser(
  email: string,
  displayName: string,
  groupId: string,
  passwordHash: string
) {
  const user = await prisma.user.upsert({
    where: { email },
    update: {
      displayName,
      passwordHash,
      userType: 'ADMIN',
      isEmailVerified: true,
      emailVerifiedAt: new Date()
    },
    create: {
      email,
      displayName,
      passwordHash,
      userType: 'ADMIN',
      isEmailVerified: true,
      emailVerifiedAt: new Date()
    }
  })
  await prisma.userGroupMember.upsert({
    where: { userId_groupId: { userId: user.id, groupId } },
    update: {},
    create: { userId: user.id, groupId }
  })
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV !== 'development') {
    throw new Error(
      'Refusing to run the demo seed unless NODE_ENV=development.'
    )
  }

  await syncPermissions(prisma)
  await bootstrapSuperAdmin(prisma)

  const permissionRows = await prisma.permission.findMany()
  const permissionIdByCode = new Map(
    permissionRows.map((row) => [row.code, row.id])
  )

  const propertyOps = await upsertGroup(
    'Property Operations',
    [Permission.CandidateReview],
    permissionIdByCode
  )
  const publisher = await upsertGroup(
    'Property Publisher',
    [Permission.PropertyPublish],
    permissionIdByCode
  )
  const leads = await upsertGroup(
    'Lead Operations',
    [Permission.LeadRead, Permission.LeadUpdate],
    permissionIdByCode
  )
  const legal = await upsertGroup(
    'Legal',
    [Permission.CandidateApprove],
    permissionIdByCode
  )
  const bank = await upsertGroup(
    'Bank',
    [Permission.CandidateApprove],
    permissionIdByCode
  )
  const finance = await upsertGroup(
    'Finance',
    [Permission.CandidateApprove],
    permissionIdByCode
  )

  if ((await prisma.approverGroup.count()) === 0) {
    await prisma.approverGroup.createMany({
      data: [
        { level: 1, groupId: legal.id, required: true },
        { level: 1, groupId: bank.id, required: true },
        { level: 2, groupId: finance.id, required: true }
      ]
    })
  }

  const passwordHash = await hashSecret(OPERATOR_PASSWORD)
  await upsertUser(
    'property-ops@auctra.test',
    'Property Operations',
    propertyOps.id,
    passwordHash
  )
  await upsertUser(
    'property-publisher@auctra.test',
    'Property Publisher',
    publisher.id,
    passwordHash
  )
  await upsertUser(
    'lead-ops@auctra.test',
    'Lead Operations',
    leads.id,
    passwordHash
  )

  console.log(
    'Seed complete (development only). Super Admin account: %s. Operator test accounts seeded.',
    SUPER_ADMIN_EMAIL
  )
}

main()
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
