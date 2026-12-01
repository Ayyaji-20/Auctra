import { readFileSync } from 'fs'
import { join } from 'path'
import { CONTRACTS_V1_ROOT } from '../src/modules/ingestion/contracts/v1/checksum'

/** Print scrape-side pin values from the current API manifest (read-only). */
const MANIFEST_PATH = join(CONTRACTS_V1_ROOT, 'manifest.json')

type Manifest = {
  contractVersion: string
  checksum: string
}

function main(): void {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Manifest

  console.log(
    `API ingestion contract ${manifest.contractVersion} — share this pin with scrapers:`
  )
  console.log('')
  console.log('1) contracts/ingestion/v1/manifest.pin.json')
  console.log(
    JSON.stringify(
      {
        contractVersion: manifest.contractVersion,
        manifestChecksum: manifest.checksum
      },
      null,
      2
    )
  )
  console.log('')
  console.log('2) ingestion/v1/constants.py')
  console.log(`CONTRACT_VERSION = "${manifest.contractVersion}"`)
  console.log('PINNED_MANIFEST_CHECKSUM = (')
  console.log(`    "${manifest.checksum}"`)
  console.log(')')
  console.log('')
  console.log(
    "3) Point AUCTRA_API_CONTRACTS at this API commit's contracts/ingestion/v1"
  )
  console.log('4) Run scraper contract tests against that package')
}

main()
