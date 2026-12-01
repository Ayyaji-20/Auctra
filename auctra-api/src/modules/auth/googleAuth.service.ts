import { OAuth2Client } from 'google-auth-library'
import type { FastifyInstance } from 'fastify'
import { env } from '../../config/env'
import {
  createUserWithIdentity,
  findIdentityByProvider,
  linkAuthIdentity
} from '../../dao/authIdentity.dao'
import { findUserByEmail, updateUserById } from '../../dao/user.dao'
import type { DbClient } from '../../infra/db'
import { BadRequestError, ForbiddenError } from '../../http/errors'
import type {
  AuthTokensOut,
  GoogleAuthInput
} from '../../interfaces/auth.interface'
import { createSessionWithTokens } from './session.service'

let _googleClient: OAuth2Client | undefined

function getGoogleClient(): OAuth2Client {
  if (!_googleClient) {
    _googleClient = new OAuth2Client(env.GOOGLE_CLIENT_ID)
  }
  return _googleClient
}

async function resolveGoogleUserId(
  tx: DbClient,
  input: {
    googleSub: string
    googleEmail: string | undefined
    googleName: string
    isEmailVerified: boolean
  }
): Promise<string> {
  const existingIdentity = await findIdentityByProvider(
    tx,
    'GOOGLE',
    input.googleSub
  )
  if (existingIdentity) {
    if (existingIdentity.user.status === 'DISABLED') {
      throw new ForbiddenError('Account is disabled', 'ACCOUNT_DISABLED')
    }
    await updateUserById(tx, existingIdentity.userId, {
      lastLoginAt: new Date()
    })
    return existingIdentity.userId
  }

  const existingUser = input.googleEmail
    ? await findUserByEmail(tx, input.googleEmail)
    : null
  if (existingUser) {
    if (existingUser.status === 'DISABLED') {
      throw new ForbiddenError('Account is disabled', 'ACCOUNT_DISABLED')
    }
    if (!input.isEmailVerified) {
      throw new BadRequestError(
        'Google email must be verified to link account.',
        'GOOGLE_AUTH_FAILED'
      )
    }
    await linkAuthIdentity(tx, existingUser.id, 'GOOGLE', input.googleSub)
    await updateUserById(tx, existingUser.id, {
      lastLoginAt: new Date(),
      displayName: existingUser.displayName ?? input.googleName,
      isEmailVerified: true,
      emailVerifiedAt: existingUser.emailVerifiedAt ?? new Date()
    })
    return existingUser.id
  }

  const newUser = await createUserWithIdentity(tx, {
    provider: 'GOOGLE',
    providerIdentifier: input.googleSub,
    displayName: input.googleName,
    email: input.googleEmail ?? null,
    isEmailVerified: input.isEmailVerified
  })
  return newUser.id
}

export async function googleSignIn(
  fastify: FastifyInstance,
  input: GoogleAuthInput
): Promise<AuthTokensOut> {
  const client = getGoogleClient()

  // 1. Verify Google ID token signature, issuer, and audience
  let payload
  try {
    const ticket = await client.verifyIdToken({
      idToken: input.credential,
      audience: env.GOOGLE_CLIENT_ID
    })
    payload = ticket.getPayload()
  } catch (err) {
    fastify.log.warn({ err }, 'Google ID token verification failed')
    throw new BadRequestError(
      'Invalid or expired Google credential.',
      'GOOGLE_AUTH_FAILED'
    )
  }

  if (!payload || !payload.sub) {
    throw new BadRequestError(
      'Invalid Google credential payload.',
      'GOOGLE_AUTH_FAILED'
    )
  }

  const googleSub = payload.sub
  const googleEmail = payload.email?.toLowerCase()
  const googleName = payload.name ?? googleEmail?.split('@')[0] ?? 'User'
  const isEmailVerified = payload.email_verified ?? false

  // 2. Resolve/link account & issue session tokens in ONE database transaction
  return fastify.prisma.$transaction(async (tx) => {
    const userId = await resolveGoogleUserId(tx, {
      googleSub,
      googleEmail,
      googleName,
      isEmailVerified
    })
    return createSessionWithTokens(tx, userId)
  })
}
