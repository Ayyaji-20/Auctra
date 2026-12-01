import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

export async function findPropertyDocumentByStorage(
  db: DbClient,
  storageBucket: string,
  storageKey: string
) {
  return db.propertyDocument.findFirst({
    where: { storageBucket, storageKey }
  })
}

export async function findPropertyDocumentById(db: DbClient, id: string) {
  return db.propertyDocument.findUnique({ where: { id } })
}

export async function findPropertyDocumentReviewProjection(
  db: DbClient,
  id: string
) {
  return db.propertyDocument.findUniqueOrThrow({
    where: { id },
    select: {
      id: true,
      publicId: true,
      propertyId: true,
      documentType: true,
      reviewStatus: true,
      isPublic: true,
      version: true
    }
  })
}

export async function createPropertyDocument(
  db: DbClient,
  data: Prisma.PropertyDocumentCreateInput
) {
  return db.propertyDocument.create({ data })
}

export async function updatePropertyDocumentById(
  db: DbClient,
  id: string,
  data: Prisma.PropertyDocumentUpdateInput
) {
  return db.propertyDocument.update({ where: { id }, data })
}

export async function updatePropertyDocumentByIdAndVersion(
  db: DbClient,
  id: string,
  version: number,
  data: Prisma.XOR<
    Prisma.PropertyDocumentUpdateManyMutationInput,
    Prisma.PropertyDocumentUncheckedUpdateManyInput
  >
) {
  return db.propertyDocument.updateMany({
    where: { id, version },
    data
  })
}
