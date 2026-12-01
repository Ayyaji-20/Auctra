import type { PrismaClient } from '@prisma/client'
import { hashSecret } from '../../lib/scraperCredential'
import { passwordFieldSchema } from '../../lib/passwordValidation'
import { deriveCodeFromName } from './deriveCode'

/**
 * The Super Admin group and account. Members of the group bypass every permission check
 * (see lib/authorization.ts), so the group itself holds no permission rows.
 * - Dev/test: bootstrapped on every API start with the fixed credentials below.
 * - Production: created once with `npm run admin:provision` (password supplied by the operator).
 */

export const SUPER_ADMIN_GROUP_NAME = 'Super Admin'
export const SUPER_ADMIN_GROUP_CODE = 'SUPER_ADMIN'
export const SUPER_ADMIN_EMAIL = 'superadmin@auctra.in'
export const SUPER_ADMIN_PASSWORD = 'a'
export const SUPER_ADMIN_DISPLAY_NAME = 'Super Admin'

/** Development and test only. Production startup must not call this. */
export function shouldBootstrapSuperAdmin(nodeEnv: string): boolean {
  return nodeEnv === 'development' || nodeEnv === 'test'
}

export async function bootstrapSuperAdminOnStartup(
  prisma: PrismaClient,
  nodeEnv: string
): Promise<void> {
  if (!shouldBootstrapSuperAdmin(nodeEnv)) {
    return
  }
  await bootstrapSuperAdmin(prisma)
}

export async function bootstrapSuperAdmin(prisma: PrismaClient): Promise<void> {
  const code = deriveCodeFromName(SUPER_ADMIN_GROUP_NAME)
  if (code !== SUPER_ADMIN_GROUP_CODE) {
    throw new Error('Super Admin group name must derive to SUPER_ADMIN')
  }

  const group = await prisma.userGroup.upsert({
    where: { code: SUPER_ADMIN_GROUP_CODE },
    update: { name: SUPER_ADMIN_GROUP_NAME, status: 'ACTIVE' },
    create: { code: SUPER_ADMIN_GROUP_CODE, name: SUPER_ADMIN_GROUP_NAME }
  })

  await prisma.userGroupPermission.deleteMany({ where: { groupId: group.id } })

  const passwordHash = await hashSecret(SUPER_ADMIN_PASSWORD)
  const user = await prisma.user.upsert({
    where: { email: SUPER_ADMIN_EMAIL },
    update: {
      displayName: SUPER_ADMIN_DISPLAY_NAME,
      passwordHash,
      status: 'ACTIVE',
      userType: 'ADMIN',
      isEmailVerified: true,
      emailVerifiedAt: new Date()
    },
    create: {
      email: SUPER_ADMIN_EMAIL,
      displayName: SUPER_ADMIN_DISPLAY_NAME,
      passwordHash,
      userType: 'ADMIN',
      isEmailVerified: true,
      emailVerifiedAt: new Date()
    }
  })

  await prisma.userGroupMember.upsert({
    where: { userId_groupId: { userId: user.id, groupId: group.id } },
    update: {},
    create: { userId: user.id, groupId: group.id }
  })
}

export type ProvisionSuperAdminInput = {
  email: string
  password: string
  displayName?: string
  nodeEnv: string
  confirm: boolean
}

export type ProvisionSuperAdminResult = 'created' | 'unchanged'

export async function provisionSuperAdmin(
  prisma: PrismaClient,
  input: ProvisionSuperAdminInput
): Promise<ProvisionSuperAdminResult> {
  if (input.nodeEnv === 'production' && !input.confirm) {
    throw new Error(
      'Set PROVISION_ADMIN_CONFIRM=true to provision an administrator when NODE_ENV=production'
    )
  }

  const email = input.email.trim().toLowerCase()
  if (!email.includes('@')) {
    throw new Error('PROVISION_ADMIN_EMAIL must be an email address')
  }
  const password = passwordFieldSchema.parse(input.password)
  const displayName = input.displayName?.trim() || 'Super Admin'

  const existing = await prisma.user.findUnique({ where: { email } })
  if (existing) {
    return 'unchanged'
  }

  const group =
    (await prisma.userGroup.findUnique({
      where: { code: SUPER_ADMIN_GROUP_CODE }
    })) ??
    (await prisma.userGroup.create({
      data: {
        code: SUPER_ADMIN_GROUP_CODE,
        name: SUPER_ADMIN_GROUP_NAME
      }
    }))

  const user = await prisma.user.create({
    data: {
      email,
      displayName,
      passwordHash: await hashSecret(password),
      userType: 'ADMIN',
      isEmailVerified: true,
      emailVerifiedAt: new Date()
    }
  })

  await prisma.userGroupMember.create({
    data: { userId: user.id, groupId: group.id }
  })

  return 'created'
}
