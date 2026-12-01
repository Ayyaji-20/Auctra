import { z } from 'zod'
import { observationResolutionSchema } from './shared'

export const observationAuditAfterDataSchema = z
  .object({
    resolution: observationResolutionSchema
  })
  .passthrough()
