import { z } from 'zod'

export const MAX_APPROVER_GROUPS = 50

export const addApproverGroupBodySchema = z
  .object({
    level: z.number().int().min(1).max(100),
    groupId: z.string().uuid(),
    required: z.boolean().optional()
  })
  .strict()

export type AddApproverGroupBody = z.infer<typeof addApproverGroupBodySchema>
