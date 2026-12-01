import { readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp } from '../helpers/buildTestApp'
import {
  createUserWithPassword,
  deleteTestUser,
  loginHeaders
} from '../helpers/authSession'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import {
  loginAsCreatedGroupMember,
  loginAsGroup,
  type GroupCode
} from '../helpers/rbac'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'
import { testEmail } from '../helpers/testDatabase'
import { getBaanknetSourceId } from '../helpers/cataloguePersistence'

const runStartFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/run-start.valid-targeted.json'
    ),
    'utf8'
  )
)

const PUBLISH_PROPERTY_ID = '00000000-0000-4000-8000-000000000001'
const MISSING_CANDIDATE_ID = '00000000-0000-4000-8000-000000000002'
const MISSING_REVIEW_CASE_ID = '00000000-0000-4000-8000-000000000003'
const MISSING_APPROVAL_STEP_ID = '00000000-0000-4000-8000-000000000004'

type MatrixRole =
  GroupCode | 'LEGAL' | 'NO_GROUP' | 'SCRAPER' | 'UNAUTHENTICATED'

type MatrixRow = {
  label: string
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  path: string
  payload?: Record<string, unknown>
  expectations: Record<MatrixRole, number>
  successCode?: number
  errorCodes?: Partial<Record<number, string>>
}

const MATRIX: MatrixRow[] = [
  {
    label: 'GET /users (access:manage)',
    method: 'GET',
    path: '/api/v1/users',
    expectations: {
      SUPER_ADMIN: 200,
      PROPERTY_OPERATIONS: 403,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    successCode: 200,
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN'
    }
  },
  {
    label: 'GET /sources (source:manage)',
    method: 'GET',
    path: '/api/v1/sources',
    expectations: {
      SUPER_ADMIN: 200,
      PROPERTY_OPERATIONS: 403,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    successCode: 200,
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN'
    }
  },
  {
    label: 'GET /scrapers (scraper:manage)',
    method: 'GET',
    path: '/api/v1/scrapers',
    expectations: {
      SUPER_ADMIN: 200,
      PROPERTY_OPERATIONS: 403,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    successCode: 200,
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN'
    }
  },
  {
    label: 'GET /ingestion/runs (ingestion:read)',
    method: 'GET',
    path: '/api/v1/ingestion/runs',
    expectations: {
      SUPER_ADMIN: 200,
      PROPERTY_OPERATIONS: 403,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 200,
      UNAUTHENTICATED: 401
    },
    successCode: 200,
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN'
    }
  },
  {
    label: 'GET /operations/candidates (candidate:review)',
    method: 'GET',
    path: '/api/v1/operations/candidates',
    expectations: {
      SUPER_ADMIN: 200,
      PROPERTY_OPERATIONS: 200,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    successCode: 200,
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN'
    }
  },
  {
    label: 'GET /operations/candidates/:id (candidate:review)',
    method: 'GET',
    path: `/api/v1/operations/candidates/${MISSING_CANDIDATE_ID}`,
    expectations: {
      SUPER_ADMIN: 404,
      PROPERTY_OPERATIONS: 404,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN',
      404: 'CANDIDATE_NOT_FOUND'
    }
  },
  {
    label:
      'GET /operations/reviewCases (candidate:review or candidate:approve)',
    method: 'GET',
    path: '/api/v1/operations/reviewCases',
    expectations: {
      SUPER_ADMIN: 200,
      PROPERTY_OPERATIONS: 200,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 200,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    successCode: 200,
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN'
    }
  },
  {
    label:
      'GET /operations/reviewCases/:id (candidate:review or candidate:approve)',
    method: 'GET',
    path: `/api/v1/operations/reviewCases/${MISSING_REVIEW_CASE_ID}`,
    expectations: {
      SUPER_ADMIN: 404,
      PROPERTY_OPERATIONS: 404,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 404,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN',
      404: 'REVIEW_CASE_NOT_FOUND'
    }
  },
  {
    label: 'GET /operations/sourceListings (candidate:review)',
    method: 'GET',
    path: '/api/v1/operations/sourceListings',
    expectations: {
      SUPER_ADMIN: 200,
      PROPERTY_OPERATIONS: 200,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    successCode: 200,
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN'
    }
  },
  {
    label: 'GET /operations/workflowMetrics (candidate:review)',
    method: 'GET',
    path: '/api/v1/operations/workflowMetrics',
    expectations: {
      SUPER_ADMIN: 200,
      PROPERTY_OPERATIONS: 200,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    successCode: 200,
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN'
    }
  },
  {
    label: 'POST /operations/properties/:id/publication (property:publish)',
    method: 'POST',
    path: `/api/v1/operations/properties/${PUBLISH_PROPERTY_ID}/publication`,
    payload: { action: 'PUBLISH', version: 1 },
    expectations: {
      SUPER_ADMIN: 404,
      PROPERTY_OPERATIONS: 403,
      PROPERTY_PUBLISHER: 404,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN',
      404: 'PROPERTY_NOT_FOUND'
    }
  },
  {
    label: 'PATCH /operations/properties/:id/archive (property:publish)',
    method: 'PATCH',
    path: `/api/v1/operations/properties/${PUBLISH_PROPERTY_ID}/archive`,
    payload: { version: 1, reason: 'Retired' },
    expectations: {
      SUPER_ADMIN: 404,
      PROPERTY_OPERATIONS: 403,
      PROPERTY_PUBLISHER: 404,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN',
      404: 'PROPERTY_NOT_FOUND'
    }
  },
  {
    label: 'GET /operations/leads (lead:read)',
    method: 'GET',
    path: '/api/v1/operations/leads',
    expectations: {
      SUPER_ADMIN: 200,
      PROPERTY_OPERATIONS: 403,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 200,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    successCode: 200,
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN'
    }
  },
  {
    label: 'GET /operations/reviewCases?inbox=approval (candidate:approve)',
    method: 'GET',
    path: '/api/v1/operations/reviewCases?inbox=approval',
    expectations: {
      SUPER_ADMIN: 200,
      PROPERTY_OPERATIONS: 403,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 200,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    successCode: 200,
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN'
    }
  },
  {
    label: 'POST /operations/reviewCases/:id/submit (candidate:review)',
    method: 'POST',
    path: `/api/v1/operations/reviewCases/${MISSING_REVIEW_CASE_ID}/submit`,
    payload: { version: 1 },
    expectations: {
      SUPER_ADMIN: 404,
      PROPERTY_OPERATIONS: 404,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN',
      404: 'REVIEW_CASE_NOT_FOUND'
    }
  },
  {
    label:
      'POST /operations/reviewCases/:id/decisions (candidate:review or candidate:approve)',
    method: 'POST',
    path: `/api/v1/operations/reviewCases/${MISSING_REVIEW_CASE_ID}/decisions`,
    payload: {
      version: 1,
      decision: 'REJECT',
      reasonCode: 'INVALID_DATA',
      reasonNote: 'Not in inbox'
    },
    expectations: {
      SUPER_ADMIN: 404,
      PROPERTY_OPERATIONS: 404,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 404,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN',
      404: 'REVIEW_CASE_NOT_FOUND'
    }
  },
  {
    label: 'GET /operations/approverGroups (access:manage)',
    method: 'GET',
    path: '/api/v1/operations/approverGroups',
    expectations: {
      SUPER_ADMIN: 200,
      PROPERTY_OPERATIONS: 403,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    successCode: 200,
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN'
    }
  },
  {
    label: 'POST /operations/approverGroups (access:manage)',
    method: 'POST',
    path: '/api/v1/operations/approverGroups',
    payload: { level: 1, groupId: MISSING_APPROVAL_STEP_ID },
    expectations: {
      SUPER_ADMIN: 422,
      PROPERTY_OPERATIONS: 403,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN',
      422: 'APPROVER_GROUP_INVALID'
    }
  },
  {
    label: 'DELETE /operations/approverGroups/:id (access:manage)',
    method: 'DELETE',
    path: `/api/v1/operations/approverGroups/${MISSING_APPROVAL_STEP_ID}`,
    expectations: {
      SUPER_ADMIN: 404,
      PROPERTY_OPERATIONS: 403,
      PROPERTY_PUBLISHER: 403,
      LEAD_OPERATIONS: 403,
      LEGAL: 403,
      NO_GROUP: 403,
      SCRAPER: 401,
      UNAUTHENTICATED: 401
    },
    errorCodes: {
      401: 'AUTHENTICATION_REQUIRED',
      403: 'FORBIDDEN',
      404: 'APPROVER_GROUP_NOT_FOUND'
    }
  }
]

const ROLES: MatrixRole[] = [
  'SUPER_ADMIN',
  'PROPERTY_OPERATIONS',
  'PROPERTY_PUBLISHER',
  'LEAD_OPERATIONS',
  'LEGAL',
  'NO_GROUP',
  'SCRAPER',
  'UNAUTHENTICATED'
]

describe('authorization denial matrix', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let baanknetId!: string
  let scraper!: RegisteredScraper
  let roleHeaders!: Record<MatrixRole, Record<string, string> | undefined>
  let noGroupUserId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    baanknetId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetId)

    const noGroupUser = await createUserWithPassword(app.prisma, {
      email: testEmail('no-group'),
      displayName: 'No Group'
    })
    noGroupUserId = noGroupUser.id

    roleHeaders = {
      SUPER_ADMIN: await loginAsGroup(app, 'SUPER_ADMIN'),
      PROPERTY_OPERATIONS: await loginAsGroup(app, 'PROPERTY_OPERATIONS'),
      PROPERTY_PUBLISHER: await loginAsGroup(app, 'PROPERTY_PUBLISHER'),
      LEAD_OPERATIONS: await loginAsGroup(app, 'LEAD_OPERATIONS'),
      LEGAL: (await loginAsCreatedGroupMember(app, 'LEGAL')).headers,
      NO_GROUP: await loginHeaders(app, noGroupUser.email!),
      SCRAPER: bearerHeader(
        scraper.credential.keyId,
        scraper.credential.secret
      ),
      UNAUTHENTICATED: undefined
    }
  })

  afterAll(async () => {
    await deleteTestUser(app.prisma, noGroupUserId)
    await app.close()
  })

  describe.each(MATRIX)('$label', (row) => {
    it.each(ROLES.map((role) => [role, row.expectations[role]] as const))(
      '%s → %s',
      async (role, expectedStatus) => {
        const headers = roleHeaders[role]
          ? {
              ...roleHeaders[role],
              ...(row.payload ? { 'content-type': 'application/json' } : {})
            }
          : row.payload
            ? { 'content-type': 'application/json' }
            : undefined

        const response = await app.inject({
          method: row.method,
          url: row.path,
          ...(headers ? { headers } : {}),
          ...(row.payload ? { payload: row.payload } : {})
        })

        if (expectedStatus >= 200 && expectedStatus < 300) {
          expectSuccessEnvelope(response, expectedStatus)
          return
        }

        const errorCode = row.errorCodes?.[expectedStatus]
        expect(errorCode).toBeDefined()

        if (expectedStatus === 501) {
          const body = response.json() as {
            success: false
            error: { code: string; retryable: boolean }
          }
          expect(response.statusCode).toBe(501)
          expect(body.success).toBe(false)
          expect(body.error.code).toBe(errorCode)
          expect(body.error.retryable).toBe(false)
          return
        }

        expectErrorEnvelope(response, expectedStatus, errorCode!)
      }
    )
  })

  it('scraper cannot read another scraper crawl run (404)', async () => {
    const owner = await registerScraper(app, baanknetId)
    const other = await registerScraper(app, baanknetId)

    const started = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(owner.credential.keyId, owner.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: { ...runStartFixture, clientRunId: randomUUID() }
    })
    const { crawlRunId } = expectSuccessEnvelope(started, 201).data as {
      crawlRunId: string
    }

    const foreign = await app.inject({
      method: 'GET',
      url: `/api/v1/ingestion/runs/${crawlRunId}`,
      headers: bearerHeader(other.credential.keyId, other.credential.secret)
    })

    expectErrorEnvelope(foreign, 404, 'RUN_NOT_FOUND')
  })
})
