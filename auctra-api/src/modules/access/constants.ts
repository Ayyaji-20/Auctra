import { SUPER_ADMIN_GROUP_CODE } from './superAdmin'

export const SYSTEM_GROUP_CODES = new Set([SUPER_ADMIN_GROUP_CODE])

export const GROUP_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,49}$/

export const SOURCE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,49}$/

export const SCRAPER_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,79}$/

export function isSystemGroupCode(code: string): boolean {
  return SYSTEM_GROUP_CODES.has(code)
}

export function isSuperAdminGroupCode(code: string): boolean {
  return code === SUPER_ADMIN_GROUP_CODE
}

export function normalizeGroupCode(code: string): string {
  return code.trim().toUpperCase()
}

export function normalizePermissionCode(code: string): string {
  return code.trim().toLowerCase()
}
