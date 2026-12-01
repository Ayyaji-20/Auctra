import type { z } from 'zod'
import type { createSourceBodySchema } from '../schemas/sources'
export type SourceOut = {
  id: string
  code: string
  name: string
  baseUrl: string
  description: string | null
  status: string
  version: number
  createdAt: string
  updatedAt: string
}

export type CreateSourceInput = z.infer<typeof createSourceBodySchema>

export type VersionedTransitionInput = {
  version: number
}
