import { z } from 'zod'
import { isoUtcTimestampSchema } from '../modules/ingestion/contracts/v1/common'

export const registerScraperBodySchema = z.object({
  sourceId: z.string().uuid(),
  name: z.string().min(1).max(150),
  description: z.string().max(2000).optional(),
  contractVersion: z.string().min(1).max(20).optional()
})

export const updateScraperScheduleBodySchema = z
  .object({
    version: z.number().int().positive(),
    nextRunAt: isoUtcTimestampSchema.nullable().optional(),
    scheduleIntervalSeconds: z.number().int().positive().optional()
  })
  .strict()
  .refine(
    (value) =>
      value.nextRunAt !== undefined ||
      value.scheduleIntervalSeconds !== undefined,
    { message: 'At least one schedule field is required' }
  )
