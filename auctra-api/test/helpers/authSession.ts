import type { PrismaClient } from '@prisma/client'
import { humanBearerHeader } from '../../src/lib/accessToken'
import { hashSecret } from '../../src/lib/scraperCredential'
import {
  SUPER_ADMIN_EMAIL,
  SUPER_ADMIN_PASSWORD
} from '../../src/modules/access/superAdmin'
import type { TestApp } from './buildTestApp'
import { TEST_ADMIN_PASSWORD } from './testDatabase'

export const TEST_USER_PASSWORD = TEST_ADMIN_PASSWORD
export { TEST_ADMIN_PASSWORD }
export { SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD }

export type LoginTokens = {
  accessToken: string
  refreshToken: string
}

export async function createUserWithPassword(
  prisma: PrismaClient,
  data: {
    email: string
    displayName: string
    password?: string
    userType?: 'ADMIN' | 'CUSTOMER'
    isEmailVerified?: boolean
  }
) {
  const password = data.password ?? TEST_USER_PASSWORD
  return prisma.user.create({
    data: {
      email: data.email,
      displayName: data.displayName,
      passwordHash: await hashSecret(password),
      ...(data.userType ? { userType: data.userType } : {}),
      ...(data.isEmailVerified !== undefined
        ? {
            isEmailVerified: data.isEmailVerified,
            emailVerifiedAt: data.isEmailVerified ? new Date() : null
          }
        : {})
    }
  })
}

export async function loginAsAdmin(
  app: TestApp,
  password = SUPER_ADMIN_PASSWORD
): Promise<LoginTokens> {
  return loginUser(app, SUPER_ADMIN_EMAIL, password)
}

export async function loginUser(
  app: TestApp,
  email: string,
  password = TEST_USER_PASSWORD
): Promise<LoginTokens> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'content-type': 'application/json' },
    payload: { email, password }
  })

  if (response.statusCode !== 200) {
    throw new Error(`login failed: ${response.statusCode} ${response.payload}`)
  }

  const body = response.json() as { data: LoginTokens }
  return body.data
}

export function accessAuthHeader(accessToken: string): Record<string, string> {
  return humanBearerHeader(accessToken)
}

export async function loginHeaders(
  app: TestApp,
  email: string,
  password = TEST_USER_PASSWORD
): Promise<Record<string, string>> {
  const tokens = await loginUser(app, email, password)
  return accessAuthHeader(tokens.accessToken)
}

export async function deleteTestUser(
  prisma: PrismaClient,
  userId: string
): Promise<void> {
  await prisma.humanSession.deleteMany({ where: { userId } })
  await prisma.user.delete({ where: { id: userId } })
}

export async function loginAsAdminHeader(
  app: TestApp
): Promise<Record<string, string>> {
  const tokens = await loginAsAdmin(app)
  return accessAuthHeader(tokens.accessToken)
}
