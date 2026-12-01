import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'
import { describe, expect, it } from 'vitest'

describe('case-owned approval state migration', () => {
  it('copies existing scoped evidence without resetting cases or group decisions', async () => {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
    const schema = 'case_state_' + randomUUID().replaceAll('-', '')
    const initial = await readFile(
      path.resolve(
        'prisma/migrations/20261024120000_add_review_case_subjects/migration.sql'
      ),
      'utf8'
    )
    const migration = await readFile(
      path.resolve(
        'prisma/migrations/20261026100000_store_approval_state_on_review_cases/migration.sql'
      ),
      'utf8'
    )
    await client.connect()
    try {
      await client.query('BEGIN')
      await client.query(`CREATE SCHEMA "${schema}"`)
      await client.query(`SET LOCAL search_path TO "${schema}"`)
      await client.query(
        'CREATE TABLE review_cases(id UUID PRIMARY KEY,status TEXT NOT NULL,version INT NOT NULL); CREATE TABLE review_case_approval_steps(id UUID PRIMARY KEY,review_case_id UUID NOT NULL, status TEXT NOT NULL,decided_by UUID, decided_at TIMESTAMPTZ);'
      )
      const caseId = randomUUID(),
        legacyId = randomUUID(),
        subjectId = randomUUID()
      await client.query(
        "INSERT INTO review_cases VALUES ($1,'APPROVED',7),($2,'APPROVED',4)",
        [caseId, legacyId]
      )
      await client.query(
        "INSERT INTO review_case_approval_steps VALUES ($1,$2,'APPROVED',$3,'2026-10-01T12:00:00Z')",
        [randomUUID(), caseId, randomUUID()]
      )
      await client.query(initial)
      await client.query(
        `INSERT INTO review_case_subjects (id,review_case_id,cycle,kind,subject_key,status,revision,snapshot_data,content_hash,created_at,updated_at) VALUES ($1,$2,3,'PROPERTY','source:original','APPROVED',2,$3,$4,'2026-10-01T12:00:00Z','2026-10-01T12:01:00Z')`,
        [
          subjectId,
          caseId,
          {
            data: { title: 'Original reviewed content' },
            documentChecksums: ['a'.repeat(64)]
          },
          'b'.repeat(64)
        ]
      )
      const beforeCases = (
        await client.query('SELECT * FROM review_cases ORDER BY id')
      ).rows
      const beforeSteps = (
        await client.query(
          'SELECT * FROM review_case_approval_steps ORDER BY id'
        )
      ).rows
      await client.query(migration)
      expect(
        (
          await client.query(
            'SELECT id,status,version FROM review_cases ORDER BY id'
          )
        ).rows
      ).toEqual(beforeCases)
      expect(
        (
          await client.query(
            'SELECT * FROM review_case_approval_steps ORDER BY id'
          )
        ).rows
      ).toEqual(beforeSteps)
      const state = (
        await client.query(
          'SELECT approval_state FROM review_cases WHERE id=$1',
          [caseId]
        )
      ).rows[0].approval_state
      expect(state).toMatchObject({
        version: 1,
        subjects: [
          {
            id: subjectId,
            reviewCaseId: caseId,
            cycle: 3,
            kind: 'PROPERTY',
            status: 'APPROVED',
            revision: 2,
            contentHash: 'b'.repeat(64),
            snapshotData: {
              data: { title: 'Original reviewed content' },
              documentChecksums: ['a'.repeat(64)]
            }
          }
        ]
      })
      expect(
        (
          await client.query(
            'SELECT approval_state FROM review_cases WHERE id=$1',
            [legacyId]
          )
        ).rows[0].approval_state
      ).toBeNull()
      expect(
        (
          await client.query(
            'SELECT count(*)::int AS count FROM review_case_subjects'
          )
        ).rows[0].count
      ).toBe(1)
    } finally {
      await client.query('ROLLBACK')
      await client.end()
    }
  })
})
