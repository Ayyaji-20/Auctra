import { UnprocessableEntityError } from '../../http/errors'
import type { IngestionRecord } from '../ingestion/contracts/v1/record'

function isBlank(value: string | number | null | undefined): boolean {
  return value == null || String(value).trim() === ''
}

export function collectMaterializationIssues(
  record: Pick<IngestionRecord, 'property' | 'auction'>
): Array<{ path: string; message: string }> {
  const issues: Array<{ path: string; message: string }> = []
  if (isBlank(record.property?.propertyType)) {
    issues.push({
      path: 'property.propertyType',
      message: 'Property type is required to approve'
    })
  }
  if (isBlank(record.property?.address?.line1)) {
    issues.push({
      path: 'property.address.line1',
      message: 'Address is required to approve'
    })
  }
  if (isBlank(record.property?.address?.city)) {
    issues.push({
      path: 'property.address.city',
      message: 'City is required to approve'
    })
  }
  if (isBlank(record.property?.address?.state)) {
    issues.push({
      path: 'property.address.state',
      message: 'State is required to approve'
    })
  }
  const reserveAmount =
    typeof record.auction?.reservePrice === 'string' ||
    typeof record.auction?.reservePrice === 'number'
      ? record.auction.reservePrice
      : record.auction?.reservePrice?.amount
  if (isBlank(reserveAmount)) {
    issues.push({
      path: 'auction.reservePrice',
      message: 'Reserve price is required to approve'
    })
  }
  if (
    record.auction?.status == null ||
    !['SCHEDULED', 'OPEN', 'CLOSED'].includes(record.auction.status)
  ) {
    issues.push({
      path: 'auction.status',
      message: 'Auction status must be SCHEDULED, OPEN, or CLOSED to approve'
    })
  }
  if (isBlank(record.auction?.auctionStartsAt)) {
    issues.push({
      path: 'auction.auctionStartsAt',
      message: 'Auction start time is required to approve'
    })
  }
  return issues
}

export function assertRecordMaterializable(record: IngestionRecord): void {
  const details = collectMaterializationIssues(record)
  if (details.length === 0) {
    return
  }
  throw new UnprocessableEntityError(
    'Candidate is missing catalogue fields required to approve',
    'CANDIDATE_NOT_MATERIALIZABLE',
    details
  )
}
