import type { z } from 'zod'
import type {
  loginBodySchema,
  logoutBodySchema,
  refreshBodySchema
} from '../schemas/auth'
import type { registerBodySchema } from '../lib/passwordValidation'
import type {
  googleAuthBodySchema,
  otpSendBodySchema,
  otpVerifyBodySchema
} from '../schemas/otp'

export type AuthTokensOut = {
  accessToken: string
  refreshToken: string
}

export type LoginInput = z.infer<typeof loginBodySchema>

export type RefreshInput = z.infer<typeof refreshBodySchema>

export type LogoutInput = z.infer<typeof logoutBodySchema>

export type RegisterInput = z.infer<typeof registerBodySchema>

export type RegisterOut = {
  id: string
  email: string
  displayName: string
  isEmailVerified: boolean
}

export type ForgotPasswordOut = {
  message: string
}

export type OtpSendInput = z.infer<typeof otpSendBodySchema>
export type OtpVerifyInput = z.infer<typeof otpVerifyBodySchema>
export type GoogleAuthInput = z.infer<typeof googleAuthBodySchema>

export type OtpSendOut = {
  requestId: string
  expiresInSeconds: number
  resendAfterSeconds: number
}
