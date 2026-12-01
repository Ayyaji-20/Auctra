import type { PropertyAreaUnit } from '@prisma/client'
import {
  ADDRESS_WORD_ALIASES,
  CITY_ALIASES,
  NAME_DROP_WORDS,
  NAME_WORD_ALIASES,
  STATE_ALIASES
} from './aliases'

type Text = string | null | undefined

// Regional units (cent, guntha, kanal, marla, bigha…) are left out on purpose: several vary
// by state, so their areas are not compared rather than compared with a guessed factor.
const SQ_FT_PER_UNIT: Partial<Record<PropertyAreaUnit, number>> = {
  SQ_FT: 1,
  SQ_M: 10.763910417,
  SQ_YARD: 9,
  ACRE: 43_560,
  HECTARE: 107_639.104167
}

function toAsciiDigits(value: string): string {
  return value.replace(/[०-९]/g, (digit) =>
    String(digit.charCodeAt(0) - 0x0966)
  )
}

function mapWords(
  text: string,
  aliases: Readonly<Record<string, string>>,
  drop: ReadonlySet<string> = new Set()
): string {
  return text
    .split(' ')
    .filter((word) => !drop.has(word))
    .map((word) => aliases[word] ?? word)
    .filter(Boolean)
    .join(' ')
}

/** Lowercase, keep letters/digits in any script, everything else becomes one space. */
export function normalizeText(value: Text): string {
  if (!value) return ''
  return toAsciiDigits(value.normalize('NFKC').toLowerCase())
    .replace(
      /(?<![\p{L}\p{N}])((?:\p{L}\.){2,})/gu,
      (initials) => `${initials.replaceAll('.', '')} `
    )
    .replaceAll('&', ' and ')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
}

export function normalizeAddressLine(value: Text): string {
  return mapWords(normalizeText(value), ADDRESS_WORD_ALIASES)
}

export function canonicalCity(value: Text): string {
  const city = normalizeText(value)
  return CITY_ALIASES[city] ?? city
}

export function canonicalState(value: Text): string {
  const state = normalizeText(value)
  return STATE_ALIASES[state] ?? state
}

/** Spellings that share one canonical city, for a database prefilter. */
export function cityQueryValues(city: Text): string[] {
  const canonical = canonicalCity(city)
  if (!canonical) return []
  const aliases = Object.entries(CITY_ALIASES)
    .filter(([, value]) => value === canonical)
    .map(([key]) => key)
  return [...new Set([canonical, ...aliases])]
}

/** Borrower, owner or guarantor name with honorifics and relation markers removed. */
export function normalizePartyName(value: Text): string {
  if (!value) return ''
  const withoutMarkers = value
    .toLowerCase()
    .replace(/\bm\s*\/\s*s\b/g, ' ')
    .replace(/\b[swdc]\s*\/\s*o\b/g, ' ')
  return mapWords(
    normalizeText(withoutMarkers),
    NAME_WORD_ALIASES,
    NAME_DROP_WORDS
  )
}

function canonicalNumberToken(token: string): string {
  const [first = '', ...rest] = token.split(/[/-]/)
  const strip = (part: string) => part.replace(/^0+(?=\d)/, '')
  return (
    strip(first) +
    rest
      .filter(Boolean)
      .map((part) => (/^\p{L}$/u.test(part) ? part : `/${strip(part)}`))
      .join('')
  )
}

/**
 * Flat, plot, survey and house numbers: `"Flat 302, Plot 12/A"` → {302, 12a}.
 * Ordinals ("2nd cross") and 6+ digit numbers (PIN codes, phones) are not identifying.
 */
export function extractAddressNumbers(value: Text): Set<string> {
  const numbers = new Set<string>()
  if (!value) return numbers
  const text = toAsciiDigits(value.normalize('NFKC').toLowerCase()).replace(
    /\s*([/-])\s*/g,
    '$1'
  )
  const pattern =
    /(?<![\p{L}\p{N}])(\d+(?:[/-][\p{L}\d]+)*\p{L}?)(?![\p{L}\p{N}])/gu
  for (const [token] of text.matchAll(pattern)) {
    if (/^\d{6,}$/.test(token)) continue
    numbers.add(canonicalNumberToken(token))
  }
  return numbers
}

export function areaInSqFt(
  value: string | number | { toString(): string } | null | undefined,
  unit: PropertyAreaUnit | null | undefined
): number | null {
  const factor = unit ? SQ_FT_PER_UNIT[unit] : undefined
  if (value == null || factor === undefined) return null
  const numeric = Number(String(value))
  if (!Number.isFinite(numeric) || numeric <= 0) return null
  return numeric * factor
}
