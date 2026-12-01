import type { PropertyStatus } from '@prisma/client'

export type PropertyPublicationOut = {
  propertyId: string
  publicId: string
  status: PropertyStatus
  version: number
  publicSnapshotVersion: number
  publishedAt: string | null
  unpublishedAt: string | null
  reason: string | null
}
