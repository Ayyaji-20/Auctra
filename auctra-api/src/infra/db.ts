import { PrismaClient, type Prisma } from '@prisma/client'
import { env } from '../config/env'

export type DbClient = PrismaClient | Prisma.TransactionClient

export type Databases = {
  primary: PrismaClient
  replica: PrismaClient // this is not used currently but we can use it in future for read operations
}

export async function connectDatabases(): Promise<Databases> {
  const primary = new PrismaClient()
  await primary.$connect()
  const replicaUrl = env.DATABASE_REPLICA_URL
  if (!replicaUrl || replicaUrl === env.DATABASE_URL) {
    return { primary, replica: primary }
  }
  const replica = new PrismaClient({ datasourceUrl: replicaUrl })
  await replica.$connect()
  return { primary, replica }
}

export async function disconnectDatabases(databases: Databases): Promise<void> {
  const clients = new Set([databases.primary, databases.replica])
  await Promise.all([...clients].map((client) => client.$disconnect()))
}

export async function isDatabaseUp(prisma: PrismaClient): Promise<boolean> {
  try {
    await prisma.source.findFirst({ select: { id: true } })
    return true
  } catch {
    return false
  }
}
