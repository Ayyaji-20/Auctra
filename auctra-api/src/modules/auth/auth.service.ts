import type { PrismaClient } from '@prisma/client'
import type { Principal } from '../../lib/principal'
import type { ScraperPrincipal } from '../../lib/principal'
import { verifySecretWithTimingProtection } from '../../lib/scraperCredential'
import { findUserByIdWithPrincipal } from '../../dao/user.dao'
import {
  findScraperCredentialByKeyId,
  touchScraperCredentialLastUsed
} from '../../dao/scraperCredential.dao'
import { allPermissionCodes, Permission } from '../access/permissions'
import { isSuperAdminGroupCode } from '../access/constants'
import { getCachedPrincipal, setCachedPrincipal } from './principalCache'

export async function resolvePrincipal(
  prisma: PrismaClient,
  identityId: string
): Promise<Principal | null> {
  const cached = getCachedPrincipal(identityId)
  if (cached) {
    return cached
  }

  const user = await findUserByIdWithPrincipal(prisma, identityId)

  if (!user) {
    return null
  }

  const permissionSet = new Set<string>()
  let isSuperAdmin = false
  for (const membership of user.groupMemberships) {
    if (membership.group.status !== 'ACTIVE') {
      continue
    }
    if (isSuperAdminGroupCode(membership.group.code)) {
      isSuperAdmin = true
    }
    for (const gp of membership.group.permissions) {
      permissionSet.add(gp.permission.code)
    }
  }

  const principal: Principal = {
    identityId: user.id,
    identityType: 'HUMAN',
    status: user.status,
    isSuperAdmin,
    permissions: isSuperAdmin
      ? [...allPermissionCodes()]
      : [...permissionSet].sort()
  }

  setCachedPrincipal(identityId, principal)
  return principal
}

export type ScraperDenyReason =
  'unauthenticated' | 'scraper_disabled' | 'source_disabled'

export type ScraperAuthResult =
  | { ok: true; principal: ScraperPrincipal }
  | { ok: false; reason: ScraperDenyReason }

const SCRAPER_PERMISSIONS = [
  Permission.IngestionWrite,
  Permission.IngestionRead
] as const

export type ScraperAuthOptions = {
  allowDisabledScraper?: boolean
}

export async function resolveScraperPrincipal(
  prisma: PrismaClient,
  keyId: string,
  secret: string,
  options: ScraperAuthOptions = {}
): Promise<ScraperAuthResult> {
  const credential = await findScraperCredentialByKeyId(prisma, keyId)

  const secretValid = await verifySecretWithTimingProtection(
    secret,
    credential?.secretHash
  )

  if (
    !credential ||
    credential.status !== 'ACTIVE' ||
    !secretValid ||
    (credential.expiresAt !== null && credential.expiresAt <= new Date())
  ) {
    return { ok: false, reason: 'unauthenticated' }
  }

  const scraper = credential.scraper
  if (scraper.status === 'DISABLED' && !options.allowDisabledScraper) {
    return { ok: false, reason: 'scraper_disabled' }
  }
  if (scraper.source.status === 'DISABLED') {
    return { ok: false, reason: 'source_disabled' }
  }

  await touchScraperCredentialLastUsed(prisma, credential.id, new Date())

  return {
    ok: true,
    principal: {
      identityId: scraper.id,
      identityType: 'SCRAPER',
      status: scraper.status,
      permissions: [...SCRAPER_PERMISSIONS],
      sourceId: scraper.sourceId,
      scraperId: scraper.id,
      nextRunAt: scraper.nextRunAt,
      scheduleIntervalSeconds: scraper.scheduleIntervalSeconds
    }
  }
}
