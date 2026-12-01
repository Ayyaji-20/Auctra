import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Prisma } from '@prisma/client'
import { buildTestApp } from '../helpers/buildTestApp'
import { getBaanknetSourceId } from '../helpers/cataloguePersistence'
import { getAdminUserId, testEmail } from '../helpers/testDatabase'
import { SUPER_ADMIN_EMAIL } from '../../src/modules/access/superAdmin'

function fakeSecretHash(label: string): string {
  return createHash('sha256').update(`test-verifier:${label}`).digest('hex')
}

describe('Source / Scraper / ScraperCredential persistence', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    adminId = await getAdminUserId(app.prisma)
  })

  afterAll(async () => {
    await app.close()
  })

  async function anyBaanknetScraper() {
    const sourceId = await getBaanknetSourceId(app.prisma)
    const existing = await app.prisma.scraper.findFirst({
      where: { sourceId }
    })
    if (existing) {
      return existing
    }
    return app.prisma.scraper.create({
      data: {
        sourceId,
        code: `TEST-${randomUUID().slice(0, 8).toUpperCase()}`,
        name: 'Test scraper',
        createdById: adminId,
        updatedById: adminId
      }
    })
  }

  it('rejects duplicate source code', async () => {
    const code = `SRC-${randomUUID().slice(0, 8).toUpperCase()}`
    await app.prisma.source.create({
      data: {
        code,
        name: 'Unique source',
        baseUrl: 'https://example.invalid',
        createdById: adminId,
        updatedById: adminId
      }
    })
    await expect(
      app.prisma.source.create({
        data: {
          code,
          name: 'Duplicate source',
          baseUrl: 'https://example.invalid',
          createdById: adminId,
          updatedById: adminId
        }
      })
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('rejects duplicate scraper identity within the same source', async () => {
    const existing = await anyBaanknetScraper()

    await expect(
      app.prisma.scraper.create({
        data: {
          sourceId: existing.sourceId,
          code: existing.code,
          name: 'Duplicate scraper',
          createdById: adminId,
          updatedById: adminId
        }
      })
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('allows the same scraper code on a different source', async () => {
    const other = await app.prisma.source.create({
      data: {
        code: `SRC-${randomUUID().slice(0, 8)}`,
        name: 'Other Source',
        baseUrl: 'https://other.example.invalid',
        createdById: adminId,
        updatedById: adminId
      }
    })

    const baanknetScraper = await anyBaanknetScraper()

    const created = await app.prisma.scraper.create({
      data: {
        sourceId: other.id,
        code: baanknetScraper.code,
        name: 'Same code different source',
        createdById: adminId,
        updatedById: adminId
      }
    })

    expect(created.sourceId).toBe(other.id)
    expect(created.code).toBe(baanknetScraper.code)
  })

  it('rejects duplicate credential keyId', async () => {
    const scraper = await app.prisma.scraper.create({
      data: {
        sourceId: await getBaanknetSourceId(app.prisma),
        code: `cred-unique-${randomUUID().slice(0, 8)}`,
        name: 'Credential uniqueness scraper',
        createdById: adminId,
        updatedById: adminId
      }
    })
    const keyId = `key_${randomUUID()}`

    await app.prisma.scraperCredential.create({
      data: {
        scraperId: scraper.id,
        keyId,
        secretHash: fakeSecretHash('first'),
        createdById: adminId
      }
    })

    await expect(
      app.prisma.scraperCredential.create({
        data: {
          scraperId: scraper.id,
          keyId,
          secretHash: fakeSecretHash('second'),
          createdById: adminId
        }
      })
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('supports one-time issue, rotation overlap, and revocation fields', async () => {
    const scraper = await app.prisma.scraper.create({
      data: {
        sourceId: await getBaanknetSourceId(app.prisma),
        code: `cred-lifecycle-${randomUUID().slice(0, 8)}`,
        name: 'Credential lifecycle scraper',
        createdById: adminId,
        updatedById: adminId
      }
    })

    const issued = await app.prisma.scraperCredential.create({
      data: {
        scraperId: scraper.id,
        keyId: `key_issue_${randomUUID()}`,
        secretHash: fakeSecretHash('issue'),
        status: 'ACTIVE',
        createdById: adminId
      }
    })

    expect(issued.secretHash).toMatch(/^[a-f0-9]{64}$/)
    expect(issued.revokedAt).toBeNull()
    expect(issued.expiresAt).toBeNull()

    const rotated = await app.prisma.scraperCredential.create({
      data: {
        scraperId: scraper.id,
        keyId: `key_rotate_${randomUUID()}`,
        secretHash: fakeSecretHash('rotate'),
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 60_000),
        createdById: adminId
      }
    })

    const revoked = await app.prisma.scraperCredential.update({
      where: { id: issued.id },
      data: {
        status: 'REVOKED',
        revokedAt: new Date()
      }
    })

    const expired = await app.prisma.scraperCredential.update({
      where: { id: rotated.id },
      data: {
        status: 'EXPIRED',
        expiresAt: new Date(Date.now() - 1_000)
      }
    })

    expect(revoked.status).toBe('REVOKED')
    expect(revoked.revokedAt).toBeInstanceOf(Date)
    expect(expired.status).toBe('EXPIRED')
    expect(expired.expiresAt).toBeInstanceOf(Date)

    const activeCount = await app.prisma.scraperCredential.count({
      where: { scraperId: scraper.id, status: 'ACTIVE' }
    })
    expect(activeCount).toBe(0)
  })

  it('never stores a plaintext secret column — only secretHash', async () => {
    const fields = Prisma.dmmf.datamodel.models
      .find((m) => m.name === 'ScraperCredential')
      ?.fields.map((f) => f.name)

    expect(fields).toContain('secretHash')
    expect(fields).not.toContain('secret')
    expect(fields).not.toContain('plaintextSecret')
    expect(fields).not.toContain('clientSecret')
  })

  it('can attach multiple scrapers to BAANKNET', async () => {
    const sourceId = await getBaanknetSourceId(app.prisma)
    await anyBaanknetScraper()

    const extra = await app.prisma.scraper.create({
      data: {
        sourceId,
        code: `extra-${randomUUID().slice(0, 8)}`,
        name: 'Extra BAANKNET scraper',
        createdById: adminId,
        updatedById: adminId
      }
    })

    const count = await app.prisma.scraper.count({
      where: { sourceId }
    })
    expect(count).toBeGreaterThanOrEqual(2)
    expect(extra.sourceId).toBe(sourceId)
  })

  it('rejects credential rows that would require a missing createdBy user', async () => {
    const scraper = await anyBaanknetScraper()

    await expect(
      app.prisma.scraperCredential.create({
        data: {
          scraperId: scraper.id,
          keyId: `key_${randomUUID()}`,
          secretHash: fakeSecretHash('orphan'),
          createdById: randomUUID()
        }
      })
    ).rejects.toMatchObject({ code: 'P2003' })
  })

  it('ships an optional prisma seed script and bootstraps Super Admin', async () => {
    expect(existsSync(join(process.cwd(), 'prisma/seed.ts'))).toBe(true)

    const admin = await app.prisma.user.findUniqueOrThrow({
      where: { email: SUPER_ADMIN_EMAIL }
    })
    expect(admin.displayName).toBeTruthy()
    expect(testEmail('x')).toContain('@test.auctra.local')
  })
})
