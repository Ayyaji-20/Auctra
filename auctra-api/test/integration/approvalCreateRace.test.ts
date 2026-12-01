import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { getAdminUserId } from '../helpers/testDatabase'
import { getBaanknetSourceId } from '../helpers/cataloguePersistence'
import { sampleRecordFromFixture } from '../helpers/ingestionPersistence'
import { ingestionRecordSchema } from '../../src/modules/ingestion/contracts/v1/record'
import { approveCreateNew } from '../../src/modules/operations/reviewCases/approval/catalogueWrite.service'
import { ConflictError } from '../../src/http/errors'
import type { CandidateApprovalContext } from '../../src/modules/operations/reviewCases/approval/candidateApprovalContext'

/**
 * Two final approvals that create the same new source listing at the same moment.
 * Both pass the "listing already exists?" check; the loser hits the unique index
 * when the winner commits. Postgres aborts the loser's transaction, so it must
 * fail cleanly (409) rather than attempt recovery inside it.
 */
describe('approveCreateNew under a concurrent create', () => {
  let app!: TestApp
  let adminId!: string
  let sourceId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
    sourceId = await getBaanknetSourceId(app.prisma)
  })

  afterAll(async () => {
    await app.close()
  })

  it('lets one approval create the listing and answers the other with 409', async () => {
    const raw = structuredClone(sampleRecordFromFixture())
    const id = `RACE-${randomUUID().slice(0, 8)}`
    raw.sourceRecordId = id
    raw.recordKey = `BAANKNET:${id}`
    const record = ingestionRecordSchema.parse(raw)
    const ctx: CandidateApprovalContext = {
      sourceId,
      linkedProperty: null,
      linkedSourceListing: null,
      linkedPropertyId: null,
      linkedSourceListingId: null,
      observationResolution: 'NEW_UNLINKED'
    }

    const results = await Promise.allSettled(
      [1, 2].map(() =>
        app.prisma.$transaction(
          (tx) => approveCreateNew(tx, ctx, record, adminId),
          { timeout: 20_000 }
        )
      )
    )

    const created = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(created).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    const error = (rejected[0] as PromiseRejectedResult).reason
    expect(error).toBeInstanceOf(ConflictError)
    expect((error as ConflictError).code).toBe('SOURCE_LISTING_ALREADY_EXISTS')

    // The losing transaction rolled back completely: one listing, one property.
    const listings = await app.prisma.sourceListing.findMany({
      where: { sourceId, sourceRecordId: id }
    })
    expect(listings).toHaveLength(1)
  })
})
