import { readFileSync } from 'fs'
import { join } from 'path'
import Ajv2020 from 'ajv/dist/2020'
import addFormats from 'ajv-formats'
import { describe, expect, it } from 'vitest'
import { CONTRACTS_V1_ROOT } from '../../../../src/modules/ingestion/contracts/v1'
import { loadFixture, loadFixtureById, loadManifest } from './helpers'

const SCHEMA_BY_KIND: Record<string, string> = {
  record: 'schemas/record.json',
  batch: 'schemas/batch.request.json',
  runStart: 'schemas/run-start.request.json',
  complete: 'schemas/complete.request.json',
  fail: 'schemas/fail.request.json'
}

function loadSchema(relativePath: string): object {
  return JSON.parse(readFileSync(join(CONTRACTS_V1_ROOT, relativePath), 'utf8'))
}

function createValidator(relativePath: string) {
  const ajv = new Ajv2020({ allErrors: true, strict: false })
  addFormats(ajv)
  return ajv.compile(loadSchema(relativePath))
}

function schemaPropertyCount(schema: Record<string, unknown>): number {
  if (schema.properties && typeof schema.properties === 'object') {
    return Object.keys(schema.properties).length
  }
  return 0
}

describe('ingestion contract v1 JSON schemas', () => {
  const manifest = loadManifest()

  it('generates non-empty schema artifacts for every manifest entry', () => {
    for (const schemaPath of Object.values(manifest.schemas)) {
      const schema = loadSchema(schemaPath) as Record<string, unknown>
      expect(schemaPropertyCount(schema)).toBeGreaterThan(0)
    }
  })

  it('validates every structurally valid fixture against its JSON schema', () => {
    for (const fixture of manifest.fixtures) {
      if (fixture.expect !== 'valid') {
        continue
      }

      const schemaPath = SCHEMA_BY_KIND[fixture.kind]
      if (!schemaPath) {
        continue
      }

      const validate = createValidator(schemaPath)
      const payload = loadFixture(fixture.path)
      const valid = validate(payload)

      expect(valid, JSON.stringify(validate.errors, null, 2)).toBe(true)
    }
  })

  it('rejects structurally invalid record fixtures at the JSON schema layer', () => {
    const validate = createValidator(SCHEMA_BY_KIND.record)

    for (const id of [
      'record.missing-required-field',
      'record.invalid-money-type'
    ]) {
      const payload = loadFixtureById(id)
      expect(validate(payload)).toBe(false)
    }
  })

  it('rejects structurally invalid run-start fixtures at the JSON schema layer', () => {
    const validate = createValidator(SCHEMA_BY_KIND.runStart)

    for (const id of [
      'run-start.unsupported-version',
      'run-start.malformed-envelope'
    ]) {
      const payload = loadFixtureById(id)
      expect(validate(payload)).toBe(false)
    }
  })
})
