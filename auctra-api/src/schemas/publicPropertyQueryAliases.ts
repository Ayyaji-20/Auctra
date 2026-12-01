import type { RefinementCtx } from 'zod'

export const MAX_GEO_RADIUS_KM = 50

const RADIUS_PATTERN = /^(\d+(?:\.\d+)?)\s*(km)?$/i

export type PublicPropertyQueryAliasInput = {
  lat?: number
  lng?: number
  radiusKm?: number
  radius?: string | number
  reservePriceMin?: number
  reservePriceMax?: number
  minPrice?: number
  maxPrice?: number
}

export function parseRadiusKmInput(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined
  }
  if (typeof value === 'number') {
    return value
  }
  if (typeof value === 'string') {
    const match = value.trim().match(RADIUS_PATTERN)
    if (!match) {
      return Number.NaN
    }
    return Number(match[1])
  }
  return Number.NaN
}

export function resolveAliasedNumber(
  canonical: number | undefined,
  alias: number | undefined
): { value: number | undefined; conflict: boolean } {
  if (canonical === undefined) {
    return { value: alias, conflict: false }
  }
  if (alias === undefined) {
    return { value: canonical, conflict: false }
  }
  return { value: canonical, conflict: canonical !== alias }
}

function addIssue(ctx: RefinementCtx, path: string[], message: string) {
  ctx.addIssue({ code: 'custom', path, message })
}

export function refinePublicPropertyQueryAliases(
  value: PublicPropertyQueryAliasInput,
  ctx: RefinementCtx
): void {
  const minPrice = resolveAliasedNumber(value.reservePriceMin, value.minPrice)
  if (minPrice.conflict) {
    addIssue(
      ctx,
      ['minPrice'],
      'minPrice must match reservePriceMin when both are provided'
    )
  }
  const maxPrice = resolveAliasedNumber(value.reservePriceMax, value.maxPrice)
  if (maxPrice.conflict) {
    addIssue(
      ctx,
      ['maxPrice'],
      'maxPrice must match reservePriceMax when both are provided'
    )
  }

  const parsedRadius = parseRadiusKmInput(value.radius)
  if (value.radius !== undefined && !Number.isFinite(parsedRadius)) {
    addIssue(ctx, ['radius'], 'radius must be a number of kilometres, e.g. 2km')
    return
  }
  if (
    parsedRadius !== undefined &&
    Number.isFinite(parsedRadius) &&
    (parsedRadius <= 0 || parsedRadius > MAX_GEO_RADIUS_KM)
  ) {
    addIssue(
      ctx,
      ['radius'],
      `radius must be greater than 0 and at most ${MAX_GEO_RADIUS_KM}`
    )
  }
  const radius = resolveAliasedNumber(value.radiusKm, parsedRadius)
  if (radius.conflict) {
    addIssue(
      ctx,
      ['radius'],
      'radius must match radiusKm when both are provided'
    )
  }

  const hasLat = value.lat !== undefined
  const hasLng = value.lng !== undefined
  if (radius.value !== undefined && (!hasLat || !hasLng)) {
    addIssue(
      ctx,
      [value.radiusKm !== undefined ? 'radiusKm' : 'radius'],
      'radiusKm requires lat and lng'
    )
  }
}

export function canonicalizePublicPropertyQuery<
  T extends PublicPropertyQueryAliasInput
>(
  value: T
): Omit<T, 'minPrice' | 'maxPrice' | 'radius'> & {
  reservePriceMin?: number
  reservePriceMax?: number
  radiusKm?: number
} {
  const { minPrice, maxPrice, radius, ...rest } = value
  const parsedRadius = parseRadiusKmInput(radius)
  return {
    ...rest,
    reservePriceMin: rest.reservePriceMin ?? minPrice,
    reservePriceMax: rest.reservePriceMax ?? maxPrice,
    radiusKm:
      rest.radiusKm ??
      (parsedRadius !== undefined && Number.isFinite(parsedRadius)
        ? parsedRadius
        : undefined)
  }
}
