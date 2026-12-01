import { isPlainObject } from '../../../shared/objects'
import type {
  FieldProvenance,
  UnionConflict,
  UnionFieldEntry
} from '../../../interfaces/reviewCase.interface'
import type { EffectiveRecord } from '../../../schemas/effectiveRecord'
import { asEffectiveRecord } from '../../../schemas/effectiveRecord'

export const CATALOGUE_SOURCE_ID = '__catalogue__'
export const CATALOGUE_SOURCE_CODE = 'CATALOGUE'

export type CandidateContribution = {
  candidateId: string
  sourceId: string
  sourceCode: string
  observedAt: string
  effective: EffectiveRecord
}

export function flattenPaths(
  value: unknown,
  prefix = ''
): Array<{ path: string; value: unknown }> {
  if (!isPlainObject(value)) {
    return prefix ? [{ path: prefix, value }] : []
  }

  const entries: Array<{ path: string; value: unknown }> = []
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (isPlainObject(child) && Object.keys(child).length > 0) {
      entries.push(...flattenPaths(child, path))
    } else {
      entries.push({ path, value: child })
    }
  }
  return entries
}

function provenanceFromContribution(
  contribution: CandidateContribution
): FieldProvenance {
  return {
    candidateId: contribution.candidateId,
    sourceId: contribution.sourceId,
    sourceCode: contribution.sourceCode,
    observedAt: contribution.observedAt
  }
}

function catalogueProvenance(): FieldProvenance {
  return {
    candidateId: CATALOGUE_SOURCE_ID,
    sourceId: CATALOGUE_SOURCE_ID,
    sourceCode: CATALOGUE_SOURCE_CODE,
    observedAt: ''
  }
}

function getValueAtPath(effective: EffectiveRecord, path: string): unknown {
  const segments = path.split('.')
  let current: unknown = effective
  for (const segment of segments) {
    if (!isPlainObject(current)) {
      return undefined
    }
    current = current[segment]
  }
  return current
}

export type FieldChoice =
  | { __choice: 'catalogue' | 'incoming' | 'ignore' }
  | { __choice: 'source'; sourceId: string }

export type FieldSelectionInput =
  | null
  | boolean
  | number
  | string
  | FieldSelectionInput[]
  | { [key: string]: FieldSelectionInput }

function isFieldChoice(value: unknown): value is FieldChoice {
  if (!isPlainObject(value)) {
    return false
  }
  if (value.__choice === 'source') {
    return Object.keys(value).length === 2 && typeof value.sourceId === 'string'
  }
  return (
    Object.keys(value).length === 1 &&
    (value.__choice === 'catalogue' ||
      value.__choice === 'incoming' ||
      value.__choice === 'ignore')
  )
}

function isSourceChoice(
  value: unknown
): value is { __choice: 'source'; sourceId: string } {
  return isFieldChoice(value) && value.__choice === 'source'
}

function uniqueIncomingValues(values: unknown[]): unknown[] {
  const unique = new Map<string, unknown>()
  for (const value of values) {
    const key = JSON.stringify(value ?? null)
    if (!unique.has(key)) {
      unique.set(key, value)
    }
  }
  return [...unique.values()]
}

export function resolveFieldSelection(
  _path: string,
  selection: FieldSelectionInput | undefined,
  catalogueValue: unknown | undefined,
  incomingValues: unknown[]
): unknown | undefined {
  if (selection === undefined) {
    return undefined
  }

  if (isFieldChoice(selection) && selection.__choice === 'catalogue') {
    return catalogueValue
  }

  if (isFieldChoice(selection) && selection.__choice === 'incoming') {
    const uniqueIncoming = uniqueIncomingValues(incomingValues)
    return uniqueIncoming.length === 1 ? uniqueIncoming[0] : undefined
  }

  return selection
}

function deletePathValue(target: Record<string, unknown>, path: string): void {
  const segments = path.split('.')
  let current: Record<string, unknown> = target
  for (let index = 0; index < segments.length - 1; index += 1) {
    const next = current[segments[index]!]
    if (!isPlainObject(next)) {
      return
    }
    current = next
  }
  delete current[segments[segments.length - 1]!]
}

function setPathValue(
  target: Record<string, unknown>,
  path: string,
  value: unknown
): void {
  const segments = path.split('.')
  let current: Record<string, unknown> = target
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]!
    if (!isPlainObject(current[segment])) {
      current[segment] = {}
    }
    current = current[segment] as Record<string, unknown>
  }
  current[segments[segments.length - 1]!] = value
}

function latestObservationPerSource(
  options: Array<{ value: unknown; source: FieldProvenance }>
): Array<{ value: unknown; source: FieldProvenance }> {
  const catalogue = options.filter(
    (option) => option.source.sourceCode === CATALOGUE_SOURCE_CODE
  )

  const latestBySourceId = new Map<
    string,
    Array<{ value: unknown; source: FieldProvenance }>
  >()

  for (const option of options) {
    if (option.source.sourceCode === CATALOGUE_SOURCE_CODE) {
      continue
    }

    const sourceId = option.source.sourceId
    const current = latestBySourceId.get(sourceId)

    if (!current) {
      latestBySourceId.set(sourceId, [option])
      continue
    }

    const latestObservedAt = current[0]!.source.observedAt

    if (option.source.observedAt > latestObservedAt) {
      latestBySourceId.set(sourceId, [option])
      continue
    }

    if (option.source.observedAt < latestObservedAt) {
      continue
    }

    const optionValueKey = JSON.stringify(option.value ?? null)

    const identicalIndex = current.findIndex(
      (existing) => JSON.stringify(existing.value ?? null) === optionValueKey
    )

    if (identicalIndex === -1) {
      current.push(option)
      continue
    }
    const existing = current[identicalIndex]!

    if (option.source.candidateId < existing.source.candidateId) {
      current[identicalIndex] = option
    }
  }

  return [...catalogue, ...Array.from(latestBySourceId.values()).flat()]
}

export function buildUnionFromContributions(
  contributions: CandidateContribution[],
  fieldSelections: Record<string, FieldSelectionInput> = {},
  catalogueEffective: EffectiveRecord | null = null
): { fields: UnionFieldEntry[]; conflicts: UnionConflict[] } {
  const byPath = new Map<
    string,
    Array<{ value: unknown; source: FieldProvenance }>
  >()

  if (catalogueEffective) {
    const catalogueSource = catalogueProvenance()
    for (const { path, value } of flattenPaths(catalogueEffective)) {
      if (value === undefined) {
        continue
      }
      const bucket = byPath.get(path) ?? []
      bucket.push({ value, source: catalogueSource })
      byPath.set(path, bucket)
    }
  }

  for (const contribution of contributions) {
    const source = provenanceFromContribution(contribution)
    for (const { path, value } of flattenPaths(contribution.effective)) {
      if (value === null || value === undefined) {
        continue
      }
      const bucket = byPath.get(path) ?? []
      bucket.push({ value, source })
      byPath.set(path, bucket)
    }
  }

  const fields: UnionFieldEntry[] = []
  const conflicts: UnionConflict[] = []

  for (const [path, selection] of Object.entries(fieldSelections)) {
    if (!byPath.has(path) && !isFieldChoice(selection)) byPath.set(path, [])
  }

  for (const [path, options] of byPath.entries()) {
    const comparable = latestObservationPerSource(options)
    const rawCatalogueValue = catalogueEffective
      ? getValueAtPath(catalogueEffective, path)
      : undefined
    const catalogueValue = rawCatalogueValue ?? null
    const selection = fieldSelections[path]
    if (isFieldChoice(selection) && selection.__choice === 'ignore') {
      fields.push({
        path,
        value: rawCatalogueValue ?? null,
        catalogueValue,
        sources: comparable.map((option) => option.source),
        status: 'ignored'
      })
      continue
    }
    if (isSourceChoice(selection)) {
      const chosen = comparable.find(
        (option) =>
          option.source.sourceCode !== CATALOGUE_SOURCE_CODE &&
          option.source.sourceId === selection.sourceId
      )
      if (chosen) {
        fields.push({
          path,
          value: chosen.value,
          catalogueValue,
          sources: comparable.map((option) => option.source),
          status: 'selected'
        })
        continue
      }
    }
    const incomingValues = comparable
      .filter((option) => option.source.sourceCode !== CATALOGUE_SOURCE_CODE)
      .map((option) => option.value)
    const resolvedSelection = resolveFieldSelection(
      path,
      fieldSelections[path],
      rawCatalogueValue,
      incomingValues
    )
    if (resolvedSelection !== undefined) {
      fields.push({
        path,
        value: resolvedSelection,
        catalogueValue,
        sources: comparable.map((option) => option.source),
        status: 'selected'
      })
      continue
    }
    const hasCatalogue = comparable.some(
      (option) => option.source.sourceCode === CATALOGUE_SOURCE_CODE
    )
    const hasIncoming = comparable.some(
      (option) => option.source.sourceCode !== CATALOGUE_SOURCE_CODE
    )
    // Portal data overwrites the catalogue; only portals that disagree with each other conflict.
    const contenders = hasIncoming
      ? comparable.filter(
          (option) => option.source.sourceCode !== CATALOGUE_SOURCE_CODE
        )
      : comparable
    const uniqueValues = new Map<
      string,
      { value: unknown; sources: FieldProvenance[] }
    >()
    for (const option of contenders) {
      const key = JSON.stringify(option.value ?? null)
      const existing = uniqueValues.get(key)
      if (existing) {
        existing.sources.push(option.source)
      } else {
        uniqueValues.set(key, {
          value: option.value,
          sources: [option.source]
        })
      }
    }

    if (uniqueValues.size === 1) {
      const only = [...uniqueValues.values()][0]!
      let status: UnionFieldEntry['status'] = 'agreed'
      if (hasCatalogue && !hasIncoming) {
        status = 'catalogue_only'
      } else if (hasCatalogue) {
        status =
          JSON.stringify(only.value ?? null) === JSON.stringify(catalogueValue)
            ? 'agreed'
            : 'selected'
      } else if (only.sources.length === 1) {
        status = 'enrichment'
      }

      fields.push({
        path,
        value: only.value,
        catalogueValue,
        sources: only.sources,
        status
      })
      continue
    }

    const conflictOptions = [...uniqueValues.values()]
    conflicts.push({ path, options: conflictOptions })
    fields.push({
      path,
      value: conflictOptions[0]?.value ?? null,
      catalogueValue,
      sources: conflictOptions.flatMap((option) => option.sources),
      status: 'conflict'
    })
  }

  return { fields, conflicts }
}

export function hasUnresolvedUnionConflicts(
  conflictsOrUnion: UnionConflict[] | { conflicts: UnionConflict[] }
): boolean {
  const conflicts = Array.isArray(conflictsOrUnion)
    ? conflictsOrUnion
    : (conflictsOrUnion?.conflicts ?? [])
  return (
    conflicts.filter((c) => {
      if (
        c.path === 'photos' ||
        c.path === 'documents' ||
        c.path === 'sourcePropertyId' ||
        c.path === 'sourceRecordId' ||
        c.path === 'sourceUrl' ||
        c.path === 'recordKey' ||
        c.path.startsWith('sourceSnapshot.') ||
        c.path.startsWith('bankContact.') ||
        c.path.startsWith('hashes.')
      ) {
        return false
      }
      return true
    }).length > 0
  )
}

export function buildEnrichedEffective(
  contributions: CandidateContribution[],
  fieldSelections: Record<string, FieldSelectionInput>,
  catalogueEffective: EffectiveRecord | null
): EffectiveRecord {
  const union = buildUnionFromContributions(
    contributions,
    fieldSelections,
    catalogueEffective
  )

  const base = asEffectiveRecord(
    catalogueEffective
      ? structuredClone(catalogueEffective)
      : structuredClone(
          contributions[contributions.length - 1]?.effective ?? {}
        )
  )

  for (const field of union.fields) {
    if (field.status === 'conflict' || field.status === 'ignored') {
      if (field.status === 'ignored' && !catalogueEffective) {
        deletePathValue(base as Record<string, unknown>, field.path)
      }
      continue
    }
    setPathValue(base as Record<string, unknown>, field.path, field.value)
  }

  return base
}
