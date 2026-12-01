import type { z } from 'zod'
import type {
  createUserBodySchema,
  updateUserBodySchema
} from '../schemas/users'
export type UserOut = {
  id: string
  email: string | null
  phone: string | null
  displayName: string | null
  status: string
  userType: 'CUSTOMER' | 'ADMIN'
  isEmailVerified: boolean
  isPhoneVerified?: boolean
  emailVerifiedAt?: string | null
  phoneVerifiedAt?: string | null
  version: number
  groupCodes: string[]
  createdAt: string
  updatedAt: string
}

export type UserDetailOut = UserOut & {
  effectivePermissions: string[]
}

export type CreateUserInput = z.infer<typeof createUserBodySchema>

export type UpdateUserInput = z.infer<typeof updateUserBodySchema>
