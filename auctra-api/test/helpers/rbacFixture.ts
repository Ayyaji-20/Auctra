import type { PrismaClient } from '@prisma/client'
import { hashSecret } from '../../src/lib/scraperCredential'
import { deriveCodeFromName } from '../../src/modules/access/deriveCode'
import { Permission } from '../../src/modules/access/permissions'
import { bootstrapSuperAdmin } from '../../src/modules/access/superAdmin'
import { syncPermissions } from '../../src/modules/access/syncPermissions'

export const TEST_OPERATOR_PASSWORD = 'TestAdminPass123!'

export const OPERATOR_EMAILS = {
  PROPERTY_OPERATIONS: 'property-ops@auctra.test',
  PROPERTY_PUBLISHER: 'property-publisher@auctra.test',
  LEAD_OPERATIONS: 'lead-ops@auctra.test'
} as const

const FIXTURE_GROUPS: {
  name: string
  permissions: Permission[]
}[] = [
  {
    name: 'Property Operations',
    permissions: [Permission.CandidateReview]
  },
  {
    name: 'Property Publisher',
    permissions: [Permission.PropertyPublish]
  },
  {
    name: 'Lead Operations',
    permissions: [Permission.LeadRead, Permission.LeadUpdate]
  },
  { name: 'Legal', permissions: [Permission.CandidateApprove] },
  { name: 'Bank', permissions: [Permission.CandidateApprove] },
  { name: 'Finance', permissions: [Permission.CandidateApprove] }
]

const OPERATOR_USERS: {
  email: string
  displayName: string
  groupName: string
}[] = [
  {
    email: OPERATOR_EMAILS.PROPERTY_OPERATIONS,
    displayName: 'Property Operations',
    groupName: 'Property Operations'
  },
  {
    email: OPERATOR_EMAILS.PROPERTY_PUBLISHER,
    displayName: 'Property Publisher',
    groupName: 'Property Publisher'
  },
  {
    email: OPERATOR_EMAILS.LEAD_OPERATIONS,
    displayName: 'Lead Operations',
    groupName: 'Lead Operations'
  }
]

export async function seedTestAccessFixture(
  prisma: PrismaClient
): Promise<void> {
  await syncPermissions(prisma)
  await bootstrapSuperAdmin(prisma)

  const permissionRows = await prisma.permission.findMany()
  const permissionIdByCode = new Map(
    permissionRows.map((row) => [row.code, row.id])
  )

  const groupIdByName = new Map<string, string>()
  for (const group of FIXTURE_GROUPS) {
    const code = deriveCodeFromName(group.name)
    const row = await prisma.userGroup.upsert({
      where: { code },
      update: { name: group.name },
      create: { code, name: group.name }
    })
    groupIdByName.set(group.name, row.id)

    for (const permission of group.permissions) {
      const permissionId = permissionIdByCode.get(permission)
      if (!permissionId) {
        throw new Error(`Missing permission ${permission}`)
      }
      await prisma.userGroupPermission.upsert({
        where: {
          groupId_permissionId: { groupId: row.id, permissionId }
        },
        update: {},
        create: { groupId: row.id, permissionId }
      })
    }
  }

  const legalId = groupIdByName.get('Legal')
  const bankId = groupIdByName.get('Bank')
  const financeId = groupIdByName.get('Finance')
  if (!legalId || !bankId || !financeId) {
    throw new Error('Approval groups missing from test fixture')
  }

  const approverCount = await prisma.approverGroup.count()
  if (approverCount === 0) {
    await prisma.approverGroup.createMany({
      data: [
        { level: 1, groupId: legalId, required: true },
        { level: 1, groupId: bankId, required: true },
        { level: 2, groupId: financeId, required: true }
      ]
    })
  }

  const passwordHash = await hashSecret(TEST_OPERATOR_PASSWORD)
  for (const operator of OPERATOR_USERS) {
    const groupId = groupIdByName.get(operator.groupName)
    if (!groupId) {
      throw new Error(`Missing group ${operator.groupName}`)
    }
    const user = await prisma.user.upsert({
      where: { email: operator.email },
      update: {
        displayName: operator.displayName,
        passwordHash,
        userType: 'ADMIN',
        isEmailVerified: true,
        emailVerifiedAt: new Date()
      },
      create: {
        email: operator.email,
        displayName: operator.displayName,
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
}
