import type { Auction, Property, PropertyAreaUnit } from '@prisma/client'
import { isPlainObject } from '../../../shared/objects'
import type { IngestionRecord } from '../../ingestion/contracts/v1/record'
import {
  areaInSqFt,
  canonicalCity,
  canonicalState,
  extractAddressNumbers,
  normalizeAddressLine,
  normalizePartyName,
  normalizeText
} from './normalize'

/** A listing reduced to the fields used for matching. Empty string / null = unknown. */
export type MatchProfile = {
  addressLine: string
  addressNumbers: Set<string>
  locality: string
  city: string
  state: string
  postalCode: string
  borrowerName: string
  ownerName: string
  guarantorName: string
  coordinates: { lat: number; lon: number } | null
  landAreaSqFt: number | null
  builtUpAreaSqFt: number | null
  carpetAreaSqFt: number | null
  projectName: string
  floor: string
  bankName: string
  branchIfsc: string
  reservePrice: number | null
  emdAmount: number | null
  auctionDay: string
}

export type PropertyMatchRow = Pick<
  Property,
  | 'addressLine'
  | 'locality'
  | 'city'
  | 'stateCode'
  | 'postalCode'
  | 'borrowerName'
  | 'ownerName'
  | 'guarantorName'
  | 'latitude'
  | 'longitude'
  | 'areaValue'
  | 'areaUnit'
  | 'builtUpAreaValue'
  | 'builtUpAreaUnit'
  | 'carpetAreaValue'
  | 'carpetAreaUnit'
  | 'projectName'
  | 'floor'
>

export type AuctionMatchRow = Pick<
  Auction,
  'bankName' | 'branchIfsc' | 'reservePrice' | 'emdAmount' | 'auctionStartsAt'
>

type Numeric = string | number | { toString(): string } | null | undefined

function coordinates(lat: Numeric, lon: Numeric): MatchProfile['coordinates'] {
  if (lat == null || lon == null) return null
  const latitude = Number(String(lat))
  const longitude = Number(String(lon))
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null
  if (latitude === 0 && longitude === 0) return null
  return { lat: latitude, lon: longitude }
}

function amount(value: Numeric): number | null {
  if (value == null) return null
  const numeric = Number(String(value))
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null
}

const FLOOR_WORDS: Readonly<Record<string, string>> = {
  ground: '0',
  g: '0',
  gf: '0',
  basement: 'b',
  lower: 'b'
}

function normalizeFloor(value: string | null | undefined): string {
  const words = normalizeText(value)
    .split(' ')
    .filter((word) => word && word !== 'floor' && word !== 'fl')
  const first = words[0] ?? ''
  return FLOOR_WORDS[first] ?? first.replace(/^(\d+)(st|nd|rd|th)$/, '$1')
}

function auctionDay(value: Date | string | null | undefined): string {
  if (!value) return ''
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10)
}

function text(source: Record<string, unknown>, key: string): string | null {
  const value = source[key]
  return typeof value === 'string' ? value : null
}

function object(
  source: Record<string, unknown>,
  key: string
): Record<string, unknown> {
  const value = source[key]
  return isPlainObject(value) ? value : {}
}

function areaFrom(source: Record<string, unknown>, key: string): number | null {
  const area = object(source, key)
  return areaInSqFt(
    text(area, 'value'),
    text(area, 'unit') as PropertyAreaUnit | null
  )
}

/** Reads `{ property, auction }` as sent by the scraper or stored in `normalizedData`. */
export function profileFromListingData(data: unknown): MatchProfile {
  const listing = isPlainObject(data) ? data : {}
  const property = object(listing, 'property')
  const address = object(property, 'address')
  const auction = object(listing, 'auction')
  const line1 = text(address, 'line1')
  return {
    addressLine: normalizeAddressLine(line1),
    addressNumbers: extractAddressNumbers(line1),
    locality: normalizeAddressLine(text(address, 'locality')),
    city: canonicalCity(text(address, 'city')),
    state: canonicalState(text(address, 'state')),
    postalCode: normalizeText(text(address, 'postalCode')).replaceAll(' ', ''),
    borrowerName: normalizePartyName(text(property, 'borrowerName')),
    ownerName: normalizePartyName(text(property, 'ownerName')),
    guarantorName: normalizePartyName(text(property, 'guarantorName')),
    coordinates: coordinates(
      text(property, 'latitude'),
      text(property, 'longitude')
    ),
    landAreaSqFt: areaFrom(property, 'area'),
    builtUpAreaSqFt: areaFrom(property, 'builtUpArea'),
    carpetAreaSqFt: areaFrom(property, 'carpetArea'),
    projectName: normalizeText(text(property, 'projectName')),
    floor: normalizeFloor(text(property, 'floor')),
    bankName: normalizePartyName(text(auction, 'bankName')),
    branchIfsc: normalizeText(text(auction, 'branchIfsc')),
    reservePrice: amount(text(object(auction, 'reservePrice'), 'amount')),
    emdAmount: amount(text(object(auction, 'emdAmount'), 'amount')),
    auctionDay: auctionDay(text(auction, 'auctionStartsAt'))
  }
}

export function profileFromRecord(record: IngestionRecord): MatchProfile {
  return profileFromListingData(record)
}

export function profileFromProperty(
  property: PropertyMatchRow,
  auction?: AuctionMatchRow | null
): MatchProfile {
  return {
    addressLine: normalizeAddressLine(property.addressLine),
    addressNumbers: extractAddressNumbers(property.addressLine),
    locality: normalizeAddressLine(property.locality),
    city: canonicalCity(property.city),
    state: canonicalState(property.stateCode),
    postalCode: normalizeText(property.postalCode).replaceAll(' ', ''),
    borrowerName: normalizePartyName(property.borrowerName),
    ownerName: normalizePartyName(property.ownerName),
    guarantorName: normalizePartyName(property.guarantorName),
    coordinates: coordinates(property.latitude, property.longitude),
    landAreaSqFt: areaInSqFt(property.areaValue, property.areaUnit),
    builtUpAreaSqFt: areaInSqFt(
      property.builtUpAreaValue,
      property.builtUpAreaUnit
    ),
    carpetAreaSqFt: areaInSqFt(
      property.carpetAreaValue,
      property.carpetAreaUnit
    ),
    projectName: normalizeText(property.projectName),
    floor: normalizeFloor(property.floor),
    bankName: normalizePartyName(auction?.bankName),
    branchIfsc: normalizeText(auction?.branchIfsc),
    reservePrice: amount(auction?.reservePrice),
    emdAmount: amount(auction?.emdAmount),
    auctionDay: auctionDay(auction?.auctionStartsAt)
  }
}
