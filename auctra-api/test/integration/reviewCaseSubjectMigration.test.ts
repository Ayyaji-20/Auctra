import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'
import { describe, expect, it } from 'vitest'

describe('Review-case subject migration', () => {
  it('preserves legacy decisions without inventing subject approvals', async () => {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
    const schema = `subject_migration_${randomUUID().replaceAll('-', '')}`
    const migration = await readFile(
      path.resolve(
        'prisma/migrations/20261024120000_add_review_case_subjects/migration.sql'
      ),
      'utf8'
    )
    await client.connect()
    try {
      await client.query('BEGIN')
      await client.query(`CREATE SCHEMA "${schema}"`)
      await client.query(`SET LOCAL search_path TO "${schema}"`)
      await client.query(`
        CREATE TABLE review_cases (
          id UUID PRIMARY KEY, status TEXT NOT NULL, version INTEGER NOT NULL,
          approval_cycle INTEGER NOT NULL, draft_data JSONB
        );
        CREATE TABLE review_case_approval_steps (
          id UUID PRIMARY KEY, review_case_id UUID NOT NULL REFERENCES review_cases(id),
          cycle INTEGER NOT NULL, group_id UUID NOT NULL, status TEXT NOT NULL,
          decided_by UUID, decided_at TIMESTAMPTZ, reason_note TEXT
        );
      `)
      for (const status of [
        'APPROVED',
        'REJECTED',
        'PENDING',
        'BLOCKED',
        'CANCELLED'
      ]) {
        const caseId = randomUUID()
        await client.query(
          `INSERT INTO review_cases VALUES ($1, $2, 7, 3, $3)`,
          [
            caseId,
            status === 'APPROVED' || status === 'REJECTED' ? status : 'OPEN',
            { auction: { sourceAuctionId: 'legacy-123' } }
          ]
        )
        await client.query(
          `INSERT INTO review_case_approval_steps VALUES
            ($1, $2, 3, $3, $4, $5, '2026-10-01T12:00:00Z', 'Original review note')`,
          [randomUUID(), caseId, randomUUID(), status, randomUUID()]
        )
      }
      const casesBefore = await client.query(
        'SELECT * FROM review_cases ORDER BY id'
      )
      const stepsBefore = await client.query(
        'SELECT * FROM review_case_approval_steps ORDER BY id'
      )
      await client.query(migration)
      expect(
        (await client.query('SELECT * FROM review_cases ORDER BY id')).rows
      ).toEqual(casesBefore.rows)
      expect(
        (
          await client.query(
            'SELECT * FROM review_case_approval_steps ORDER BY id'
          )
        ).rows
      ).toEqual(stepsBefore.rows)
      expect(
        (await client.query('SELECT * FROM review_case_subjects')).rows
      ).toEqual([])
    } finally {
      await client.query('ROLLBACK')
      await client.end()
    }
  })
})
