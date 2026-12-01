import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { CONTRACTS_V1_ROOT } from '../src/modules/ingestion/contracts/v1/checksum'

type Manifest = {
  contractVersion: string
  checksum: string
}

type ScraperPin = {
  contractVersion: string
  manifestChecksum: string
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

function resolveScraperRoot(): string | undefined {
  const fromEnv = process.env.AUCTRA_SCRAPERS_ROOT
  if (fromEnv && existsSync(fromEnv)) {
    return resolve(fromEnv)
  }
  const sibling = resolve(process.cwd(), '../auctra-scrapers')
  if (existsSync(sibling)) {
    return sibling
  }
  return undefined
}

function assertPinMatchesApi(manifest: Manifest, scraperRoot: string): void {
  const pinPath = join(scraperRoot, 'contracts/ingestion/v1/manifest.pin.json')
  if (!existsSync(pinPath)) {
    throw new Error(
      `Scraper pin file missing at ${pinPath}. Ask the scraper team to add manifest.pin.json from npm run contracts:print-pin.`
    )
  }
  const pin = readJson<ScraperPin>(pinPath)
  if (pin.contractVersion !== manifest.contractVersion) {
    throw new Error(
      `Contract version drift: API ${manifest.contractVersion} vs scraper pin ${pin.contractVersion}. Coordinate both MRs in the same delivery cycle.`
    )
  }
  if (pin.manifestChecksum !== manifest.checksum) {
    throw new Error(
      `Manifest checksum drift: API ${manifest.checksum} vs scraper pin ${pin.manifestChecksum}. ` +
        'Run `npm run contracts:print-pin` and ask the scraper team to update manifest.pin.json and ingestion/v1/constants.py.'
    )
  }
}

function scraperPytestAvailable(scraperRoot: string): boolean {
  try {
    execFileSync('python3', ['-c', 'import pytest'], {
      cwd: scraperRoot,
      stdio: 'ignore'
    })
    return true
  } catch {
    return false
  }
}

function runScraperContractTests(
  scraperRoot: string,
  contractsRoot: string
): void {
  if (process.env.CONTRACTS_JOINT_SKIP_SCRAPER === '1') {
    console.warn(
      'CONTRACTS_JOINT_SKIP_SCRAPER=1 — skipping scraper pytest (pin check already passed).'
    )
    return
  }
  if (!scraperPytestAvailable(scraperRoot)) {
    console.warn(
      'pytest not available for scraper checkout — skipping scraper offline tests. ' +
        'Install scraper deps (`pip install -r requirements.txt`) or set CONTRACTS_JOINT_SKIP_SCRAPER=1. ' +
        'Pin checksum gate still enforced.'
    )
    return
  }
  console.log('Running scraper offline contract tests...')
  execFileSync('python3', ['-m', 'pytest', 'tests/ingestion/v1', '-q'], {
    cwd: scraperRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      AUCTRA_API_CONTRACTS: contractsRoot
    }
  })
}

function runApiJointTests(): void {
  console.log('Running API joint HTTP contract sequence...')
  execFileSync('npm', ['run', 'test:joint'], {
    cwd: process.cwd(),
    stdio: 'inherit',
    env: process.env
  })
}

function runApiOfflineContractTests(): void {
  console.log('Running API offline contract unit tests...')
  execFileSync('npm', ['test', '--', 'test/unit/ingestion/v1'], {
    cwd: process.cwd(),
    stdio: 'inherit',
    env: process.env
  })
}

function main(): void {
  const manifestPath = join(CONTRACTS_V1_ROOT, 'manifest.json')
  const manifest = readJson<Manifest>(manifestPath)
  const contractsRoot = CONTRACTS_V1_ROOT

  console.log(
    `Ingestion contract v${manifest.contractVersion} checksum ${manifest.checksum}`
  )

  runApiOfflineContractTests()

  const scraperRoot = resolveScraperRoot()
  if (scraperRoot) {
    console.log(`Scraper checkout: ${scraperRoot}`)
    assertPinMatchesApi(manifest, scraperRoot)
    runScraperContractTests(scraperRoot, contractsRoot)
  } else {
    console.warn(
      'No scraper checkout found (set AUCTRA_SCRAPERS_ROOT or clone auctra-scrapers alongside auctra-api). Skipping scraper offline tests and pin gate.'
    )
  }

  runApiJointTests()
  console.log('Joint contract suite passed.')
}

main()
