import { z } from 'zod'

export const loginBodySchema = z.object({
  email: z
    .string({ error: 'Email is required' })
    .min(1, 'Email is required')
    .email('Enter a valid email address'),
  password: z
    .string({ error: 'Password is required' })
    .min(1, 'Password is required')
})

export const refreshBodySchema = z.object({
  refreshToken: z
    .string({ error: 'Refresh token is required' })
    .min(1, 'Refresh token is required')
})

export const logoutBodySchema = z.object({
  refreshToken: z
    .string({ error: 'Refresh token is required' })
    .min(1, 'Refresh token is required')
})

export const resetPasswordValidateQuerySchema = z.object({
  token: z.string().min(1, 'Reset token is required')
})

export const verifyEmailBodySchema = z.object({
  token: z
    .string({ error: 'Verification token is required' })
    .min(1, 'Verification token is required')
})

export const resendVerificationBodySchema = z.object({
  email: z
    .string({ error: 'Email is required' })
    .min(1, 'Email is required')
    .email('Enter a valid email address')
})

export const updateProfileBodySchema = z
  .object({
    displayName: z
      .string({ error: 'Display Name is required' })
      .trim()
      .min(1, 'Display Name cannot be empty')
      .max(200, 'Display Name cannot exceed 200 characters')
  })
  .strict()

export type UpdateProfileBody = z.infer<typeof updateProfileBodySchema>
