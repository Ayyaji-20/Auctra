import { writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import {
  CONTRACT_JSON_SCHEMAS,
  toContractJsonSchema
} from '../src/modules/ingestion/contracts/v1/jsonSchemas'

const OUT_DIR = join(process.cwd(), 'contracts/ingestion/v1/schemas')

mkdirSync(OUT_DIR, { recursive: true })

for (const { file, schema } of CONTRACT_JSON_SCHEMAS) {
  writeFileSync(
    join(OUT_DIR, file),
    `${JSON.stringify(toContractJsonSchema(schema), null, 2)}\n`,
    'utf8'
  )
  console.log(`Wrote ${file}`)
}
