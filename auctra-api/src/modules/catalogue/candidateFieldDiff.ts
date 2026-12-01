import type { FieldDiffEntryOut } from '../../interfaces/candidate.interface'
import type {
  EffectiveAuction,
  EffectiveProperty
} from '../../schemas/effectiveRecord'
import {
  AUCTION_FIELDS,
  PROPERTY_FIELDS,
  type CatalogueAuctionSnapshot,
  type CatalogueField,
  type CataloguePropertySnapshot
} from './catalogueFields'

export type { CatalogueAuctionSnapshot, CataloguePropertySnapshot }

function diffEntry(
  path: string,
  candidateValue: unknown,
  catalogueValue: unknown
): FieldDiffEntryOut {
  const changed =
    JSON.stringify(candidateValue ?? null) !==
    JSON.stringify(catalogueValue ?? null)
  return { path, candidateValue, catalogueValue, changed }
}

function diffFields<Candidate, Snapshot>(
  fields: readonly CatalogueField<Candidate, Snapshot>[],
  candidate: Candidate,
  catalogue: Snapshot
): FieldDiffEntryOut[] {
  return fields.map((field) =>
    diffEntry(
      field.path,
      field.candidate(candidate, catalogue),
      field.catalogue(catalogue)
    )
  )
}

export function diffCandidateAssetClass(
  candidateAssetClass: string | undefined,
  catalogueAssetClass: string | null | undefined
): FieldDiffEntryOut[] {
  if (catalogueAssetClass == null) {
    return []
  }
  return [
    diffEntry(
      'assetClass',
      candidateAssetClass ?? 'PROPERTY',
      catalogueAssetClass
    )
  ]
}

export function diffCandidateProperty(
  effectiveProperty: EffectiveProperty | null | undefined,
  catalogueProperty: CataloguePropertySnapshot | null
): FieldDiffEntryOut[] {
  if (!effectiveProperty || !catalogueProperty) {
    return []
  }
  return diffFields(PROPERTY_FIELDS, effectiveProperty, catalogueProperty)
}

export function diffCandidateAuction(
  effectiveAuction: EffectiveAuction | null | undefined,
  catalogueAuction: CatalogueAuctionSnapshot | null
): FieldDiffEntryOut[] {
  if (!effectiveAuction || !catalogueAuction) {
    return []
  }
  return diffFields(AUCTION_FIELDS, effectiveAuction, catalogueAuction)
}

export function hasMaterialFieldDiff(entries: FieldDiffEntryOut[]): boolean {
  return entries.some((entry) => entry.changed)
}
