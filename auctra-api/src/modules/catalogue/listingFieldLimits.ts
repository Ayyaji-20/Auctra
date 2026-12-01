/**
 * Ingest and VARCHAR caps must match. maxLength rejects; it does not trim.
 * Listing prose uses 500. Highlights stays 2000. Format fields stay tight.
 */
export const LISTING_FIELD_MAX = {
  city: 500,
  locality: 500,
  district: 500,
  state: 500,
  subType: 500,
  possessionStatus: 500,
  ownershipType: 500,
  ownershipOfProperty: 500,
  titleDeedType: 500,
  nearestLandmark: 500,
  facing: 500,
  furnishing: 500,
  floor: 500,
  totalFloors: 500,
  projectName: 500,
  developerName: 500,
  ageOfConstruction: 500,
  waterAvailability: 500,
  electricityStatus: 500,
  highlights: 2000,
  amenity: 500,
  bankName: 500,
  bankBranch: 500,
  bankAddress: 500,
  legalAction: 500,
  ownerName: 500,
  borrowerName: 500,
  borrowerAddress: 2000,
  guarantorName: 500,
  guarantorAddress: 2000,
  contactName: 500,
  contactPhone: 50
} as const
