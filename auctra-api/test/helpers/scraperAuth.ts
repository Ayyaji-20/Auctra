import { randomUUID } from 'node:crypto'
import { scraperBearerToken } from '../../src/lib/scraperCredential'
import type { TestApp } from './buildTestApp'
import { loginAsAdminHeader } from './authSession'
import { expectSuccessEnvelope, type TestResponse } from './envelope'

export function uniqueScraperCode(): string {
  return `S${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`
}

export type RegisteredScraper = {
  id: string
  sourceId: string
  version: number
  credential: { keyId: string; secret: string }
}

export async function registerScraper(
  app: TestApp,
  sourceId: string
): Promise<RegisteredScraper> {
  const auth = await loginAsAdminHeader(app)
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/scrapers',
    headers: { 'content-type': 'application/json', ...auth },
    payload: {
      sourceId,
      name: `Test scraper ${randomUUID().slice(0, 8)}`
    }
  })
  const data = expectSuccessEnvelope(created as TestResponse, 201)
    .data as RegisteredScraper & {
    credential: { keyId: string; secret: string }
  }
  return {
    id: data.id,
    sourceId: data.sourceId,
    version: data.version,
    credential: data.credential
  }
}

export function bearerHeader(keyId: string, secret: string) {
  return { authorization: scraperBearerToken(keyId, secret) }
}
