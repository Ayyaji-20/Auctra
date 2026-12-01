import type { ChangeSummary } from '../../interfaces/catalogue.interface'

export function summarizeListingChange(input: {
  observedAt: string
  previousIdentityHash: string | null
  previousContentHash: string | null
  nextIdentityHash: string
  nextContentHash: string
}): ChangeSummary {
  const identityChanged =
    input.previousIdentityHash !== null &&
    input.previousIdentityHash !== input.nextIdentityHash
  const contentChanged =
    input.previousContentHash !== null &&
    input.previousContentHash !== input.nextContentHash

  return {
    identityChanged,
    contentChanged,
    previousIdentityHash: input.previousIdentityHash,
    previousContentHash: input.previousContentHash,
    observedAt: input.observedAt
  }
}

export function hasMeaningfulChange(summary: ChangeSummary): boolean {
  return summary.identityChanged || summary.contentChanged
}
