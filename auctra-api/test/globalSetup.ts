import { config as loadDotenv } from 'dotenv'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabaseName: string
  }
}

/**
 * Runs once per `vitest run`, before any test file: creates this run's own database
 * (migrations + access fixture) and drops it at the end. Workers pick the name up in
 * test/setup.ts via inject().
 */
export default async function setup(project: TestProject) {
  loadDotenv({ quiet: true })
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'FATAL: Cannot run automated tests with NODE_ENV=production. Aborting to protect production data.'
    )
  }
  process.env.NODE_ENV = 'test'
  process.env.LOG_LEVEL = 'silent'
  process.env.JWT_SECRET ??= 'test-jwt-secret-min-32-characters-long'

  // Imported after env is set: these modules read config at import time.
  const { createRunDatabase, dropRunDatabase, dropStaleRunDatabases } =
    await import('./helpers/testDatabase')

  await dropStaleRunDatabases()
  const name = await createRunDatabase()
  project.provide('testDatabaseName', name)

  return async () => {
    await dropRunDatabase(name)
  }
}
