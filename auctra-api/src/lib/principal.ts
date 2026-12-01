type PrincipalBase = {
  identityId: string
  status: string
  permissions: string[]
}

export type HumanPrincipal = PrincipalBase & {
  identityType: 'HUMAN'
  isSuperAdmin?: boolean
  scraperId?: undefined
  sourceId?: undefined
}

export type ScraperPrincipal = PrincipalBase & {
  identityType: 'SCRAPER'
  scraperId: string
  sourceId: string
  nextRunAt: Date | null
  scheduleIntervalSeconds: number
  isSuperAdmin?: undefined
}

export type Principal = HumanPrincipal | ScraperPrincipal

export function isScraperPrincipal(
  principal: Principal
): principal is ScraperPrincipal {
  return principal.identityType === 'SCRAPER'
}

/** Scrapers only see their own runs, batches and candidates; humans see all. */
export function scraperScopeWhere(principal: Principal) {
  return isScraperPrincipal(principal) ? { scraperId: principal.scraperId } : {}
}

export function scraperPrincipalOut(principal: ScraperPrincipal) {
  return {
    identityType: principal.identityType,
    identityId: principal.identityId,
    scraperId: principal.scraperId,
    sourceId: principal.sourceId,
    status: principal.status,
    permissions: principal.permissions,
    nextRunAt: principal.nextRunAt?.toISOString() ?? null,
    scheduleIntervalSeconds: principal.scheduleIntervalSeconds
  }
}
