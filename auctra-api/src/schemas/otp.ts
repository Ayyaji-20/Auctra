import { z } from 'zod'

//Request body schema for POST /api/v1/auth/otp/send

export const otpSendBodySchema = z.object({
  channel: z.enum(['SMS', 'EMAIL'], {
    error: "Channel must be either 'SMS' or 'EMAIL'"
  }),
  destination: z
    .string({ error: 'Destination is required' })
    .min(1, 'Destination is required')
})

//Request body schema for POST /api/v1/auth/otp/verify

export const otpVerifyBodySchema = z.object({
  requestId: z
    .string({ error: 'Request ID is required' })
    .uuid('Request ID must be a valid UUID'),
  code: z
    .string({ error: 'Verification code is required' })
    .regex(/^\d{6}$/, 'Verification code must be exactly 6 digits')
})

export const googleAuthBodySchema = z.object({
  credential: z
    .string({ error: 'Google Credential token is required' })
    .min(1, 'Google Credential token is required')
})
