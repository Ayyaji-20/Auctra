import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CONTRACT_JSON_SCHEMAS,
  toContractJsonSchema
} from '../../../../src/modules/ingestion/contracts/v1/jsonSchemas'
import {
  ENVELOPE_ERROR_CODES,
  RECORD_ERROR_CODES
} from '../../../../src/modules/ingestion/contracts/v1/errors'

const CONTRACT_DIR = join(process.cwd(), 'contracts/ingestion/v1')

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

describe('published scraper contract matches the Zod source', () => {
  it.each(CONTRACT_JSON_SCHEMAS.map((entry) => [entry.file, entry.schema]))(
    'schemas/%s is up to date (run npm run contracts:hand-off if this fails)',
    (file, schema) => {
      const committed = readJson(join(CONTRACT_DIR, 'schemas', file))
      expect(committed).toEqual(
        JSON.parse(JSON.stringify(toContractJsonSchema(schema)))
      )
    }
  )

  it('publishes exactly the generated schema files', () => {
    const committed = readdirSync(join(CONTRACT_DIR, 'schemas')).sort()
    const generated = CONTRACT_JSON_SCHEMAS.map((entry) => entry.file).sort()
    expect(committed).toEqual(generated)
  })

  it('error-codes.json lists every code the API can return', () => {
    const published = readJson(join(CONTRACT_DIR, 'error-codes.json')) as {
      envelope: string[]
      record: string[]
    }
    expect([...published.envelope].sort()).toEqual(
      Object.values(ENVELOPE_ERROR_CODES).sort()
    )
    expect([...published.record].sort()).toEqual(
      Object.values(RECORD_ERROR_CODES).sort()
    )
  })
})
