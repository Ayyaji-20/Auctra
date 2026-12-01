import { z } from 'zod'
import { passwordFieldSchema } from '../lib/passwordValidation'

export const createUserBodySchema = z.object({
  email: z
    .string({ error: 'Email is required' })
    .min(1, 'Email is required')
    .email('Enter a valid email address'),
  displayName: z
    .string({ error: 'Display name is required' })
    .min(1, 'Display name is required'),
  password: passwordFieldSchema,
  userType: z.enum(['ADMIN', 'CUSTOMER']).optional().default('ADMIN'),
  isEmailVerified: z.boolean().optional(),
  groupIds: z.array(z.string().uuid()).optional()
})

export const userGroupParamSchema = z.object({
  id: z.string().uuid(),
  groupId: z.string().uuid()
})

export const assignUserGroupBodySchema = z.object({
  groupId: z.string().uuid()
})

export const updateUserBodySchema = z.object({
  email: z.string().email('Enter a valid email address').optional(),
  displayName: z.string().min(1, 'Display name is required').optional(),
  userType: z.enum(['ADMIN', 'CUSTOMER']).optional(),
  isEmailVerified: z.boolean().optional(),
  version: z.number().int().positive()
})
