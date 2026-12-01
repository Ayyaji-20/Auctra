import type { AuctionStatus, UserPropertySelectionType } from '@prisma/client'
import type { DbClient } from '../infra/db'
import { isPrismaUniqueConstraintError } from '../infra/prismaErrors'
import { watchlistPropertySelect } from './property.dao'

export async function createOrFindPropertySelection(
  db: DbClient,
  userId: string,
  propertyId: string,
  selectionType: UserPropertySelectionType
) {
  try {
    const record = await db.userPropertySelection.create({
      data: {
        userId,
        propertyId,
        selectionType
      }
    })
    return { record, created: true }
  } catch (error) {
    if (!isPrismaUniqueConstraintError(error)) {
      throw error
    }
    const existing = await db.userPropertySelection.findUniqueOrThrow({
      where: {
        userId_selectionType_propertyId: {
          userId,
          selectionType,
          propertyId
        }
      }
    })
    return { record: existing, created: false }
  }
}

export async function deletePropertySelection(
  db: DbClient,
  userId: string,
  propertyId: string,
  selectionType: UserPropertySelectionType
) {
  return db.userPropertySelection.deleteMany({
    where: {
      userId,
      propertyId,
      selectionType
    }
  })
}

export async function findUserPropertySelections(
  db: DbClient,
  userId: string,
  selectionType: UserPropertySelectionType,
  auctionStatuses: readonly AuctionStatus[]
) {
  return db.userPropertySelection.findMany({
    where: {
      userId,
      selectionType,
      property: {
        status: 'ACTIVE'
      }
    },
    orderBy: [{ addedAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      addedAt: true,
      property: {
        select: watchlistPropertySelect(auctionStatuses)
      }
    }
  })
}
