import type { AuthProvider } from '@prisma/client'
import type { DbClient } from '../infra/db'

export async function findIdentityByProvider(
  db: DbClient,
  provider: AuthProvider,
  providerIdentifier: string
) {
  return db.authIdentity.findUnique({
    where: {
      provider_providerIdentifier: {
        provider,
        providerIdentifier
      }
    },
    include: {
      user: true
    }
  })
}

export async function linkAuthIdentity(
  db: DbClient,
  userId: string,
  provider: AuthProvider,
  providerIdentifier: string
) {
  return db.authIdentity.create({
    data: {
      userId,
      provider,
      providerIdentifier
    }
  })
}

export async function createUserWithIdentity(
  db: DbClient,
  data: {
    provider: AuthProvider
    providerIdentifier: string
    displayName?: string | null
    email?: string | null
    phone?: string | null
    isEmailVerified?: boolean
    isPhoneVerified?: boolean
  }
) {
  const emailVerified = data.isEmailVerified ?? data.provider === 'EMAIL'
  const phoneVerified = data.isPhoneVerified ?? data.provider === 'PHONE'
  return db.user.create({
    data: {
      email:
        data.email ??
        (data.provider === 'EMAIL' ? data.providerIdentifier : null),
      phone:
        data.phone ??
        (data.provider === 'PHONE' ? data.providerIdentifier : null),
      displayName: data.displayName ?? null,
      userType: 'CUSTOMER',
      isEmailVerified: emailVerified,
      isPhoneVerified: phoneVerified,
      emailVerifiedAt: emailVerified ? new Date() : null,
      phoneVerifiedAt: phoneVerified ? new Date() : null,
      authIdentities: {
        create: {
          provider: data.provider,
          providerIdentifier: data.providerIdentifier
        }
      }
    }
  })
}
