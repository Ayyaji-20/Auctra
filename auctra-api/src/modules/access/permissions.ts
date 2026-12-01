export enum Permission {
  SourceManage = 'source:manage',
  ScraperManage = 'scraper:manage',
  IngestionWrite = 'ingestion:write',
  IngestionRead = 'ingestion:read',
  CandidateReview = 'candidate:review',
  CandidateApprove = 'candidate:approve',
  PropertyPublish = 'property:publish',
  CatalogueRead = 'catalogue:read',
  LeadRead = 'lead:read',
  LeadUpdate = 'lead:update',
  AccessManage = 'access:manage'
}

export type PermissionCatalogEntry = {
  code: Permission
  description: string
}

export const PERMISSION_CATALOG: PermissionCatalogEntry[] = [
  {
    code: Permission.SourceManage,
    description: 'Create, update and disable sources'
  },
  {
    code: Permission.ScraperManage,
    description: 'Register, disable and manage scrapers and credentials'
  },
  {
    code: Permission.IngestionWrite,
    description: 'Submit crawl runs and ingestion batches'
  },
  {
    code: Permission.IngestionRead,
    description: 'Read crawl runs, batches and candidates'
  },
  {
    code: Permission.CandidateReview,
    description: 'Review, correct and submit ingestion candidates for approval'
  },
  {
    code: Permission.CandidateApprove,
    description:
      'Approve, reject or request changes on candidate approval items'
  },
  {
    code: Permission.PropertyPublish,
    description: 'Publish or unpublish approved properties'
  },
  {
    code: Permission.CatalogueRead,
    description:
      'Read steward-approved properties and auctions in the operations catalogue'
  },
  {
    code: Permission.LeadRead,
    description: 'View enquiries and lead activities'
  },
  {
    code: Permission.LeadUpdate,
    description: 'Update lead status and add notes'
  },
  {
    code: Permission.AccessManage,
    description: 'Manage users, groups and permission assignments'
  }
]

export function allPermissionCodes(): Permission[] {
  return PERMISSION_CATALOG.map((entry) => entry.code)
}

export function isPermissionCode(code: string): code is Permission {
  return (Object.values(Permission) as string[]).includes(code)
}
