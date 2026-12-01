import {
  assetClassSchema,
  auctionStatusSchema,
  propertyTypeSchema
} from '../ingestion/contracts/v1/common'
import { websiteStateSchema } from '../../schemas/catalogue'
import {
  reviewCaseDecisionReasonCodeSchema,
  reviewCaseTypeSchema
} from '../../schemas/reviewCase'
import { publicationUnpublishReasonCodeSchema } from '../../schemas/publication'

export type ReferenceOption = {
  code: string
  label: string
}

const PROPERTY_TYPE_LABELS: Record<string, string> = {
  RESIDENTIAL: 'Residential',
  COMMERCIAL: 'Commercial',
  INDUSTRIAL: 'Industrial',
  AGRICULTURAL: 'Agricultural',
  OTHER: 'Other'
}

const ASSET_CLASS_LABELS: Record<string, string> = {
  PROPERTY: 'Property',
  VEHICLE: 'Vehicle',
  MACHINERY: 'Machinery'
}

const AUCTION_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  SCHEDULED: 'Scheduled',
  OPEN: 'Open',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled'
}

const AREA_UNIT_LABELS: Record<string, string> = {
  SQ_FT: 'Sq. ft.',
  SQ_M: 'Sq. m',
  SQ_YARD: 'Sq. yard',
  ACRE: 'Acre',
  HECTARE: 'Hectare',
  CENT: 'Cent',
  DECIMAL: 'Decimal',
  GUNTHA: 'Guntha',
  KANAL: 'Kanal',
  MARLA: 'Marla',
  BIGHA: 'Bigha'
}

const CASE_TYPE_LABELS: Record<string, string> = {
  CREATE: 'Create',
  UPDATE: 'Update',
  REACTIVATION: 'Reactivation',
  CROSS_SOURCE_ENRICHMENT: 'Cross-source enrichment'
}

const DECISION_REASON_LABELS: Record<string, string> = {
  DATA_REVIEWED: 'Data reviewed',
  DUPLICATE_REJECTED: 'Duplicate rejected',
  INVALID_DATA: 'Invalid data',
  OPERATOR_DECISION: 'Operator decision',
  OTHER: 'Other'
}

const UNPUBLISH_REASON_LABELS: Record<string, string> = {
  OPERATOR_DECISION: 'Operator decision',
  WITHDRAWN: 'Withdrawn',
  DATA_ISSUE: 'Data issue',
  OTHER: 'Other'
}

const WEBSITE_STATE_LABELS: Record<string, string> = {
  NOT_PUBLISHED: 'Not published',
  PUBLISHED: 'Published',
  REMOVED: 'Unpublished'
}

/** BaankNet-aligned subtypes grouped by wire property type. */
const PROPERTY_SUBTYPES_BY_TYPE: Record<string, ReferenceOption[]> = {
  RESIDENTIAL: [
    { code: 'Flat', label: 'Flat / Apartment' },
    { code: 'Individual House', label: 'Individual house' },
    { code: 'Villa', label: 'Villa' },
    { code: 'Plot', label: 'Residential plot' },
    { code: 'Builder Floor', label: 'Builder floor' }
  ],
  COMMERCIAL: [
    { code: 'Office', label: 'Office' },
    { code: 'Shop', label: 'Shop / Retail' },
    { code: 'Commercial Plot', label: 'Commercial plot' },
    { code: 'Warehouse', label: 'Warehouse' },
    { code: 'Hotel', label: 'Hotel / Hospitality' }
  ],
  INDUSTRIAL: [
    { code: 'Industrial Plot', label: 'Industrial plot' },
    { code: 'Factory', label: 'Factory / Shed' },
    { code: 'Warehouse', label: 'Warehouse' }
  ],
  AGRICULTURAL: [
    { code: 'Farm Land', label: 'Farm land' },
    { code: 'Plantation', label: 'Plantation' },
    { code: 'Orchard', label: 'Orchard' }
  ],
  OTHER: [{ code: 'Other', label: 'Other' }]
}

/** ISO-ish / common Indian state & UT codes; labels match admin form-config. */
const INDIAN_STATES: ReferenceOption[] = [
  { code: 'AP', label: 'Andhra Pradesh' },
  { code: 'AR', label: 'Arunachal Pradesh' },
  { code: 'AS', label: 'Assam' },
  { code: 'BR', label: 'Bihar' },
  { code: 'CG', label: 'Chhattisgarh' },
  { code: 'GA', label: 'Goa' },
  { code: 'GJ', label: 'Gujarat' },
  { code: 'HR', label: 'Haryana' },
  { code: 'HP', label: 'Himachal Pradesh' },
  { code: 'JH', label: 'Jharkhand' },
  { code: 'KA', label: 'Karnataka' },
  { code: 'KL', label: 'Kerala' },
  { code: 'MP', label: 'Madhya Pradesh' },
  { code: 'MH', label: 'Maharashtra' },
  { code: 'MN', label: 'Manipur' },
  { code: 'ML', label: 'Meghalaya' },
  { code: 'MZ', label: 'Mizoram' },
  { code: 'NL', label: 'Nagaland' },
  { code: 'OD', label: 'Odisha' },
  { code: 'PB', label: 'Punjab' },
  { code: 'RJ', label: 'Rajasthan' },
  { code: 'SK', label: 'Sikkim' },
  { code: 'TN', label: 'Tamil Nadu' },
  { code: 'TS', label: 'Telangana' },
  { code: 'TR', label: 'Tripura' },
  { code: 'UP', label: 'Uttar Pradesh' },
  { code: 'UK', label: 'Uttarakhand' },
  { code: 'WB', label: 'West Bengal' },
  { code: 'AN', label: 'Andaman and Nicobar Islands' },
  { code: 'CH', label: 'Chandigarh' },
  { code: 'DH', label: 'Dadra and Nagar Haveli and Daman and Diu' },
  { code: 'DL', label: 'Delhi' },
  { code: 'JK', label: 'Jammu and Kashmir' },
  { code: 'LA', label: 'Ladakh' },
  { code: 'LD', label: 'Lakshadweep' },
  { code: 'PY', label: 'Puducherry' }
]

const POSSESSION_STATUSES: ReferenceOption[] = [
  { code: 'Physical', label: 'Physical' },
  { code: 'Symbolic', label: 'Symbolic' }
]

const OWNERSHIP_TYPES: ReferenceOption[] = [
  { code: 'Freehold', label: 'Freehold' },
  { code: 'Leasehold', label: 'Leasehold' },
  { code: 'Cooperative', label: 'Cooperative' },
  { code: 'Power of Attorney', label: 'Power of Attorney' }
]

function optionsFromEnum(
  schema: { options: readonly string[] },
  labels: Record<string, string>
): ReferenceOption[] {
  return schema.options.map((code) => ({
    code,
    label: labels[code] ?? code
  }))
}

export function getOperationsReferenceData() {
  return {
    assetClasses: optionsFromEnum(assetClassSchema, ASSET_CLASS_LABELS),
    propertyTypes: optionsFromEnum(propertyTypeSchema, PROPERTY_TYPE_LABELS),
    propertySubTypesByType: PROPERTY_SUBTYPES_BY_TYPE,
    auctionStatuses: optionsFromEnum(
      auctionStatusSchema,
      AUCTION_STATUS_LABELS
    ),
    areaUnits: Object.entries(AREA_UNIT_LABELS).map(([code, label]) => ({
      code,
      label
    })),
    caseTypes: optionsFromEnum(reviewCaseTypeSchema, CASE_TYPE_LABELS),
    decisionReasonCodes: optionsFromEnum(
      reviewCaseDecisionReasonCodeSchema,
      DECISION_REASON_LABELS
    ),
    unpublishReasonCodes: optionsFromEnum(
      publicationUnpublishReasonCodeSchema,
      UNPUBLISH_REASON_LABELS
    ),
    websiteStates: optionsFromEnum(websiteStateSchema, WEBSITE_STATE_LABELS),
    states: INDIAN_STATES,
    possessionStatuses: POSSESSION_STATUSES,
    ownershipTypes: OWNERSHIP_TYPES
  }
}
