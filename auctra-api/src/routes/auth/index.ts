import { actorId, actorPrincipal } from '../../http/actor'
import type { FastifyPluginAsync } from 'fastify'
import {
  loginHuman,
  logoutHuman,
  refreshHumanSession
} from '../../modules/auth/login.service'
import {
  requestPasswordReset,
  resetPasswordWithToken,
  validatePasswordResetToken
} from '../../modules/auth/passwordReset.service'
import { changeHumanPassword } from '../../modules/auth/changePassword.service'
import { registerHuman } from '../../modules/auth/register.service'
import {
  renderEmailVerificationPage,
  resendEmailVerification,
  verifyEmail
} from '../../modules/auth/emailVerification.service'
import {
  getHumanProfile,
  updateHumanProfile
} from '../../modules/auth/profile.service'
import {
  parseRequestBodyOrThrow,
  queryStringOrEmpty
} from '../../http/validate'
import {
  changePasswordBodySchema,
  forgotPasswordBodySchema,
  registerBodySchema,
  resetPasswordBodySchema
} from '../../lib/passwordValidation'
import {
  loginBodySchema,
  logoutBodySchema,
  refreshBodySchema,
  resendVerificationBodySchema,
  resetPasswordValidateQuerySchema,
  updateProfileBodySchema,
  verifyEmailBodySchema
} from '../../schemas/auth'
import { sendSuccess } from '../../http/envelope'
import { requireHumanAuth } from '../../http/guards'
import { sendOtp } from '../../modules/auth/otpSend.service'
import { verifyOtp } from '../../modules/auth/otpVerify.service'
import { googleSignIn } from '../../modules/auth/googleAuth.service'
import {
  otpSendBodySchema,
  otpVerifyBodySchema,
  googleAuthBodySchema
} from '../../schemas/otp'

const authRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post('/register', async (request, reply) => {
    const body = parseRequestBodyOrThrow(registerBodySchema, request.body, {
      message: 'Validation failed'
    })
    const user = await registerHuman(fastify, body, request.ip)
    return sendSuccess(reply, user, 201)
  })

  fastify.get('/verify-email', async (request, reply) => {
    const token = queryStringOrEmpty(request.query, 'token')
    reply.type('text/html; charset=utf-8')
    return reply
      .code(token ? 200 : 400)
      .send(renderEmailVerificationPage(token))
  })

  fastify.post('/verify-email', async (request, reply) => {
    const body = parseRequestBodyOrThrow(verifyEmailBodySchema, request.body)
    const result = await verifyEmail(fastify, body.token)
    return sendSuccess(reply, result, 200)
  })

  fastify.post('/verify/resend', async (request, reply) => {
    const body = parseRequestBodyOrThrow(
      resendVerificationBodySchema,
      request.body,
      {
        message: 'Validation failed'
      }
    )
    const result = await resendEmailVerification(
      fastify,
      body.email,
      request.ip
    )
    return sendSuccess(reply, result, 200)
  })

  fastify.post('/login', async (request, reply) => {
    const body = parseRequestBodyOrThrow(loginBodySchema, request.body)
    const tokens = await loginHuman(fastify, body, request.ip)
    return sendSuccess(reply, tokens, 200)
  })

  fastify.post('/refresh', async (request, reply) => {
    const body = parseRequestBodyOrThrow(refreshBodySchema, request.body)
    const tokens = await refreshHumanSession(fastify, body, request.ip)
    return sendSuccess(reply, tokens, 200)
  })

  fastify.post('/logout', async (request, reply) => {
    const body = parseRequestBodyOrThrow(logoutBodySchema, request.body)
    const result = await logoutHuman(fastify, body)
    return sendSuccess(reply, result, 200)
  })

  fastify.post('/forgot-password', async (request, reply) => {
    const body = parseRequestBodyOrThrow(
      forgotPasswordBodySchema,
      request.body,
      {
        message: 'Validation failed'
      }
    )
    const result = await requestPasswordReset(fastify, body.email, request.ip)
    return sendSuccess(reply, result, 200)
  })

  fastify.post('/reset-password', async (request, reply) => {
    const body = parseRequestBodyOrThrow(
      resetPasswordBodySchema,
      request.body,
      {
        message: 'Validation failed'
      }
    )
    const result = await resetPasswordWithToken(
      fastify,
      body.token,
      body.password,
      request.ip
    )
    return sendSuccess(reply, result, 200)
  })

  fastify.get('/reset-password/validate', async (request, reply) => {
    const parsed = resetPasswordValidateQuerySchema.safeParse(request.query)
    if (!parsed.success) {
      return sendSuccess(reply, {
        valid: false,
        message: 'Reset token is required'
      })
    }
    const result = await validatePasswordResetToken(fastify, parsed.data.token)
    return sendSuccess(reply, result)
  })

  fastify.get(
    '/me',
    { preHandler: requireHumanAuth() },
    async (request, reply) => {
      const profile = await getHumanProfile(fastify, actorPrincipal(request))
      return sendSuccess(reply, profile)
    }
  )

  fastify.patch(
    '/me',
    { preHandler: requireHumanAuth() },
    async (request, reply) => {
      const body = parseRequestBodyOrThrow(
        updateProfileBodySchema,
        request.body,
        { message: 'Validation failed' }
      )
      const profile = await updateHumanProfile(
        fastify,
        actorPrincipal(request),
        body
      )
      return sendSuccess(reply, profile, 200)
    }
  )

  fastify.post(
    '/change-password',
    { preHandler: requireHumanAuth() },
    async (request, reply) => {
      const body = parseRequestBodyOrThrow(
        changePasswordBodySchema,
        request.body,
        {
          message: 'Validation failed'
        }
      )
      const result = await changeHumanPassword(
        fastify,
        actorId(request),
        body.currentPassword,
        body.newPassword
      )
      return sendSuccess(reply, result, 200)
    }
  )

  fastify.post('/otp/send', async (request, reply) => {
    const body = parseRequestBodyOrThrow(otpSendBodySchema, request.body, {
      message: 'Validation failed'
    })
    const result = await sendOtp(fastify, body)
    return sendSuccess(reply, result, 200)
  })

  fastify.post('/otp/verify', async (request, reply) => {
    const body = parseRequestBodyOrThrow(otpVerifyBodySchema, request.body, {
      message: 'Validation failed'
    })
    const tokens = await verifyOtp(fastify, body)
    return sendSuccess(reply, tokens, 200)
  })

  fastify.post('/google', async (request, reply) => {
    const body = parseRequestBodyOrThrow(googleAuthBodySchema, request.body, {
      message: 'Validation failed'
    })
    const tokens = await googleSignIn(fastify, body)
    return sendSuccess(reply, tokens, 200)
  })
}

export default authRoutes
