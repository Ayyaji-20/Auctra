import type { DbClient } from '../../infra/db'
import { findCompletedAssetUploadsForKeys } from '../../dao/ingestionAssetUpload.dao'
import { parsePersistableDocumentMetadata } from './contracts/v1/document'
import type { RecordValidationResult } from './contracts/v1/errors'
import { RECORD_ERROR_CODES } from './contracts/v1/errors'
import type { IngestionRecord } from './contracts/v1/record'
import { parsePersistableSourceSnapshot } from './contracts/v1/sourceSnapshot'

type StorageReference = {
  path: string
  storageBucket: string
  storageKey: string
}

function collectStorageReferences(
  record: IngestionRecord | null
): StorageReference[] {
  if (!record) {
    return []
  }

  const references: StorageReference[] = []

  for (const [index, document] of record.documents.entries()) {
    const persistable = parsePersistableDocumentMetadata(document)
    if (!persistable) {
      continue
    }
    references.push({
      path: `documents.${index}`,
      storageBucket: persistable.storageBucket,
      storageKey: persistable.storageKey
    })
  }

  const snapshot = parsePersistableSourceSnapshot(record.sourceSnapshot)
  if (snapshot) {
    references.push({
      path: 'sourceSnapshot',
      storageBucket: snapshot.storageBucket,
      storageKey: snapshot.storageKey
    })
  }

  return references
}

/** Marks a valid record invalid when it points at an asset upload that was never completed. */
export async function applyIngestionAssetReferenceValidation(
  db: DbClient,
  input: {
    sourceId: string
    parsedRecords: (IngestionRecord | null)[]
    recordResults: RecordValidationResult[]
  }
): Promise<RecordValidationResult[]> {
  const referencesByIndex = input.parsedRecords.map((record, index) => ({
    index,
    references: collectStorageReferences(record)
  }))

  const keysToCheck = referencesByIndex.flatMap((entry) =>
    entry.references.map((reference) => ({
      storageBucket: reference.storageBucket,
      storageKey: reference.storageKey
    }))
  )

  if (keysToCheck.length === 0) {
    return input.recordResults
  }

  const completedUploads = await findCompletedAssetUploadsForKeys(db, {
    sourceId: input.sourceId,
    keys: keysToCheck
  })

  const completedKeySet = new Set(
    completedUploads.map(
      (upload) => `${upload.storageBucket}\u0000${upload.storageKey}`
    )
  )

  const updatedResults = [...input.recordResults]

  for (const entry of referencesByIndex) {
    const current = updatedResults[entry.index]
    if (
      !current ||
      current.status !== 'VALID' ||
      entry.references.length === 0
    ) {
      continue
    }
    const missingReferences = entry.references.filter(
      (reference) =>
        !completedKeySet.has(
          `${reference.storageBucket}\u0000${reference.storageKey}`
        )
    )

    if (missingReferences.length === 0) {
      continue
    }

    updatedResults[entry.index] = {
      status: 'INVALID',
      errors: missingReferences.map((reference) => ({
        code: RECORD_ERROR_CODES.ASSET_UPLOAD_NOT_COMPLETED,
        path: reference.path,
        message: 'Referenced ingestion asset upload is not completed'
      }))
    }
  }

  return updatedResults
}
