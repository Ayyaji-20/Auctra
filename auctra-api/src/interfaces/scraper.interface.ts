import type { z } from 'zod'
import type {
  registerScraperBodySchema,
  updateScraperScheduleBodySchema
} from '../schemas/scrapers'
export type ScraperCredentialOut = {
  keyId: string
  status: string
  issuedAt: string
  expiresAt: string | null
  revokedAt: string | null
}

export type ScraperOut = {
  id: string
  sourceId: string
  code: string
  name: string
  description: string | null
  contractVersion: string
  status: string
  version: number
  nextRunAt: string | null
  scheduleIntervalSeconds: number
  createdAt: string
  updatedAt: string
  credentials: ScraperCredentialOut[]
}

export type RegisterScraperInput = z.infer<typeof registerScraperBodySchema>

export type UpdateScraperScheduleInput = z.infer<
  typeof updateScraperScheduleBodySchema
>

export type ScraperCreatedOut = ScraperOut & {
  credential: ScraperCredentialOut & { secret: string }
}
