// this script is used to compute the checksum of the manifest file and updating the manifest file with the new checksum
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  computeAggregateChecksum,
  computeFixtureSha256,
  CONTRACTS_V1_ROOT
} from '../src/modules/ingestion/contracts/v1/checksum'

const MANIFEST_PATH = join(CONTRACTS_V1_ROOT, 'manifest.json')

type ManifestFixture = {
  id: string
  path: string
  kind: string
  expect: string
  sha256?: string
}

type Manifest = {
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

function refreshManifest(): Manifest {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Manifest

  manifest.fixtures = manifest.fixtures.map((fixture) => ({
    ...fixture,
    sha256: computeFixtureSha256(fixture.path)
  }))
  manifest.checksum = computeAggregateChecksum(manifest.fixtures)

  writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return manifest
}

if (require.main === module) {
  const updated = refreshManifest()
  console.log(`Updated manifest checksum: ${updated.checksum}`)
}
