import { readFileSync } from 'fs'
import { join } from 'path'
import { CONTRACTS_V1_ROOT } from '../../../../src/modules/ingestion/contracts/v1'

export type ManifestFixture = {
  id: string
  path: string
  kind: string
  expect: string
  sha256?: string
}

export type Manifest = {
  contractVersion: string
  limits: {
    maxBatchRecords: number
    maxBodyBytes: number
    ingestionAsset: {
      documentMaxBytes: number
      photoMaxBytes: number
      sourceSnapshotMaxBytes: number
    }
  }
  schemas: Record<string, string>
  fixtures: ManifestFixture[]
  checksum: string
}

export function loadManifest(): Manifest {
  return JSON.parse(
    readFileSync(join(CONTRACTS_V1_ROOT, 'manifest.json'), 'utf8')
  ) as Manifest
}

export function loadFixture(relativePath: string): unknown {
  return JSON.parse(readFileSync(join(CONTRACTS_V1_ROOT, relativePath), 'utf8'))
}

export function loadFixtureById(id: string): unknown {
  const manifest = loadManifest()
  const fixture = manifest.fixtures.find((entry) => entry.id === id)
  if (!fixture) {
    throw new Error(`Unknown fixture id: ${id}`)
  }
  return loadFixture(fixture.path)
}
