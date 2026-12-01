import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'

export const CONTRACTS_V1_ROOT = join(process.cwd(), 'contracts/ingestion/v1')

export type ChecksumFixture = {
  id: string
  path: string
}

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function normalizeJsonFile(relativePath: string): string {
  const raw = readFileSync(join(CONTRACTS_V1_ROOT, relativePath), 'utf8')
  return JSON.stringify(JSON.parse(raw))
}

// compute the hash of the file
export function computeFixtureSha256(relativePath: string): string {
  return sha256(normalizeJsonFile(relativePath))
}

export function computeAggregateChecksum(fixtures: ChecksumFixture[]): string {
  const parts = fixtures
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((fixture) => `${fixture.id}:${computeFixtureSha256(fixture.path)}`)

  return sha256(parts.join('\n'))
}
