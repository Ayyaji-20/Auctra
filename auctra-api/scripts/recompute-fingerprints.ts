import { PrismaClient } from '@prisma/client'
import {
  computePropertyFingerprint,
  computePropertyFingerprintFromListing
} from '../src/modules/catalogue/propertyFingerprint.service'

const BATCH = 100

async function recomputeProperties(prisma: PrismaClient): Promise<number> {
  let updated = 0
  let cursor: string | undefined
  for (;;) {
    const rows = await prisma.property.findMany({
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { id: 'asc' },
      select: {
        id: true,
        propertyTypeCode: true,
        addressLine: true,
        city: true,
        stateCode: true,
        postalCode: true,
        countryCode: true,
        propertyFingerprint: true
      }
    })
    if (rows.length === 0) break
    for (const row of rows) {
      const next = computePropertyFingerprint({
        propertyType: row.propertyTypeCode,
        address: {
          line1: row.addressLine,
          city: row.city,
          state: row.stateCode,
          postalCode: row.postalCode,
          country: row.countryCode
        }
      })
      if (next === row.propertyFingerprint) continue
      await prisma.property.update({
        where: { id: row.id },
        data: { propertyFingerprint: next }
      })
      updated += 1
    }
    cursor = rows[rows.length - 1]?.id
    if (rows.length < BATCH) break
  }
  return updated
}

async function recomputeOpenCases(prisma: PrismaClient): Promise<number> {
  let updated = 0
  let cursor: string | undefined
  for (;;) {
    const rows = await prisma.reviewCase.findMany({
      where: { status: 'OPEN' },
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { id: 'asc' },
      select: {
        id: true,
        propertyFingerprint: true,
        candidates: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { normalizedData: true }
        }
      }
    })
    if (rows.length === 0) break
    for (const row of rows) {
      const next = computePropertyFingerprintFromListing(
        row.candidates[0]?.normalizedData
      )
      if (next === row.propertyFingerprint) continue
      await prisma.reviewCase.update({
        where: { id: row.id },
        data: { propertyFingerprint: next }
      })
      updated += 1
    }
    cursor = rows[rows.length - 1]?.id
    if (rows.length < BATCH) break
  }
  return updated
}

async function main(): Promise<void> {
  const prisma = new PrismaClient()
  try {
    const properties = await recomputeProperties(prisma)
    const openCases = await recomputeOpenCases(prisma)
    console.log(`Updated property fingerprints: ${properties}`)
    console.log(`Updated open review-case fingerprints: ${openCases}`)
    console.log('No cases were merged or split.')
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
