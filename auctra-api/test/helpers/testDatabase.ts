import { execFileSync } from 'node:child_process'
import { PrismaClient } from '@prisma/client'
import type { PrismaClient as PrismaClientType } from '@prisma/client'
import pg from 'pg'
import { SUPER_ADMIN_EMAIL } from '../../src/modules/access/superAdmin'
import { seedTestAccessFixture, OPERATOR_EMAILS } from './rbacFixture'

/** Per-run database created by test/globalSetup.ts; falls back to the shared one. */
export function testDatabaseName(): string {
  return process.env.TEST_DATABASE_NAME ?? 'auctra_test'
}
const RUN_DATABASE_PREFIX = 'auctra_test_run_'
export const TEST_EMAIL_SUFFIX = '@test.auctra.local'
/** Password for API-created test users (min 8). Super Admin login uses SUPER_ADMIN_PASSWORD. */
export const TEST_ADMIN_PASSWORD = 'TestAdminPass123!'
export const ADMIN_EMAIL = SUPER_ADMIN_EMAIL
export { OPERATOR_EMAILS }

function withDatabaseName(url: string, databaseName: string): string {
  const parsed = new URL(url)
  parsed.pathname = `/${databaseName}`
  return parsed.toString()
}

function sourceDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL
  if (!url) {
    throw new Error(
      'DATABASE_URL is required for tests. Copy .env.example to .env and start infra with npm run docker:up:infra.'
    )
  }
  return url
}

export function pointEnvAtTestDatabase() {
  const source = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL
  if (!source) {
    return
  }
  process.env.DATABASE_URL = withDatabaseName(source, testDatabaseName())
}

async function ensureDatabaseExists(adminUrl: string, databaseName: string) {
  const client = new pg.Client({ connectionString: adminUrl })
  try {
    await client.connect()
    const result = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [databaseName]
    )
    if (result.rowCount === 0) {
      await client.query(`CREATE DATABASE ${databaseName}`)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(
      `Could not prepare test database "${databaseName}". Start Postgres with npm run docker:up:infra. ${message}`
    )
  } finally {
    await client.end().catch(() => undefined)
  }
}

function deployMigrations(databaseUrl: string) {
  const prismaBin = require.resolve('prisma/build/index.js')
  try {
    execFileSync(process.execPath, [prismaBin, 'migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (error) {
    const stderr =
      error && typeof error === 'object' && 'stderr' in error
        ? String((error as { stderr?: Buffer | string }).stderr)
        : ''
    throw new Error(
      `prisma migrate deploy failed for the test database. ${stderr || String(error)}`
    )
  }
}

async function runAccessFixture(databaseUrl: string) {
  const prisma = new PrismaClient({
    datasources: { db: { url: databaseUrl } }
  })
  try {
    await seedTestAccessFixture(prisma)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Access fixture failed for the test database. ${message}`)
  } finally {
    await prisma.$disconnect()
  }
}

let prepared: Promise<void> | undefined

async function prepareTestDatabase() {
  pointEnvAtTestDatabase()
  const testUrl = process.env.DATABASE_URL ?? sourceDatabaseUrl()
  const adminUrl = withDatabaseName(testUrl, 'postgres')

  await ensureDatabaseExists(adminUrl, testDatabaseName())
  deployMigrations(testUrl)
  await runAccessFixture(testUrl)
  process.env.DATABASE_URL = testUrl
}

// Tests never write into the local auctra database.
export async function ensureTestDatabase() {
  if (process.env.TEST_DATABASE_PREPARED === 'true') {
    return
  }
  if (!prepared) {
    prepared = prepareTestDatabase()
  }
  await prepared
}

/**
 * One database per `vitest run`, so concurrent runs (terminal, IDE watcher, CI)
 * cannot delete each other's users or sessions. Called once from test/globalSetup.ts.
 */
export async function createRunDatabase(): Promise<string> {
  const name = `${RUN_DATABASE_PREFIX}${Date.now()}_${process.pid}`
  process.env.TEST_DATABASE_NAME = name
  await prepareTestDatabase()
  process.env.TEST_DATABASE_PREPARED = 'true'
  return name
}

async function withAdminClient<T>(
  run: (client: pg.Client) => Promise<T>
): Promise<T> {
  const client = new pg.Client({
    connectionString: withDatabaseName(sourceDatabaseUrl(), 'postgres')
  })
  await client.connect()
  try {
    return await run(client)
  } finally {
    await client.end().catch(() => undefined)
  }
}

export async function dropRunDatabase(name: string): Promise<void> {
  if (!name.startsWith(RUN_DATABASE_PREFIX)) {
    return
  }
  await withAdminClient((client) =>
    client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
  )
}

/** Removes run databases left by aborted runs. Recent ones may belong to a run still in progress. */
export async function dropStaleRunDatabases(
  maxAgeMs = 6 * 60 * 60 * 1000
): Promise<void> {
  await withAdminClient(async (client) => {
    const result = await client.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE datname LIKE $1',
      [`${RUN_DATABASE_PREFIX}%`]
    )
    for (const { datname } of result.rows) {
      const startedAt = Number(
        datname.slice(RUN_DATABASE_PREFIX.length).split('_')[0]
      )
      if (Number.isFinite(startedAt) && Date.now() - startedAt > maxAgeMs) {
        await client.query(`DROP DATABASE IF EXISTS ${datname} WITH (FORCE)`)
      }
    }
  })
}

export function testEmail(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}${TEST_EMAIL_SUFFIX}`
}

export async function cleanupTestUsersByEmailSuffix(
  prisma: PrismaClientType
): Promise<void> {
  await prisma.humanSession.deleteMany({
    where: { user: { email: { endsWith: TEST_EMAIL_SUFFIX } } }
  })
  await prisma.userGroupMember.deleteMany({
    where: { user: { email: { endsWith: TEST_EMAIL_SUFFIX } } }
  })
  await prisma.user.deleteMany({
    where: {
      email: { endsWith: TEST_EMAIL_SUFFIX },
      propertiesCreated: { none: {} },
      propertiesUpdated: { none: {} },
      propertiesPublished: { none: {} },
      propertiesArchived: { none: {} },
      sourceListingsCreated: { none: {} },
      sourceListingsUpdated: { none: {} },
      sourceListingsArchived: { none: {} },
      propertyDocumentsCreated: { none: {} },
      propertyDocumentsUpdated: { none: {} },
      propertyDocumentsRejected: { none: {} }
    }
  })
}

let cachedAdminId: string | undefined

export async function getAdminUserId(prisma: {
  user: {
    findUniqueOrThrow: (args: {
      where: { email: string }
    }) => Promise<{ id: string }>
  }
}): Promise<string> {
  if (cachedAdminId) return cachedAdminId
  const admin = await prisma.user.findUniqueOrThrow({
    where: { email: ADMIN_EMAIL }
  })
  cachedAdminId = admin.id
  return cachedAdminId
}
