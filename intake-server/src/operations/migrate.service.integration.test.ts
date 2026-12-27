import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { transaction } from '#/db/database.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { grantFoundation } from '#/operations/grants.ts'

describe('the migrated authority tables', () => {
  test('real PG migration, deferred target cycle, wrong-parent FK, digest length and append-only authority', async () => {
    const db = await isolatedDatabase()
    try {
      await migrate(db.pool)
      const first = await seedAuthority(db.pool),
        second = await seedAuthority(db.pool)
      await expect(
        transaction(db.pool, (c) =>
          c.query('UPDATE target SET current_context_id=$1 WHERE id=$2', [
            second.context,
            first.target,
          ]),
        ),
      ).rejects.toMatchObject({ code: '23503' })
      await expect(
        db.pool.query('INSERT INTO target_context VALUES ($1,$2,2,$3)', [
          randomUUID(),
          first.target,
          Buffer.alloc(31),
        ]),
      ).rejects.toMatchObject({ code: '23514' })
      await expect(
        db.pool.query('UPDATE target_context SET generation=3 WHERE id=$1', [first.context]),
      ).rejects.toThrow(/immutable_authority/)
      await expect(
        db.pool.query('DELETE FROM target WHERE id=$1', [first.target]),
      ).rejects.toMatchObject({
        code: '23503',
      })
      await expect(
        transaction(db.pool, (c) =>
          c.query('INSERT INTO target(id,current_context_id,profile) VALUES ($1,$2,$3)', [
            randomUUID(),
            randomUUID(),
            'owned-disposable',
          ]),
        ),
      ).rejects.toMatchObject({ code: '23503' })
      const role = `intake_${randomUUID().replaceAll('-', '')}`
      await db.pool.query(`CREATE ROLE ${role} NOSUPERUSER NOCREATEDB NOCREATEROLE`)
      try {
        await grantFoundation(db.pool, role)
        await expect(
          transaction(db.pool, async (c) => {
            await c.query(`SET LOCAL ROLE ${role}`)
            await c.query('CREATE TABLE forbidden(id uuid)')
          }),
        ).rejects.toMatchObject({ code: '42501' })
        await expect(
          transaction(db.pool, async (c) => {
            await c.query(`SET LOCAL ROLE ${role}`)
            await c.query('UPDATE target SET revision=revision+1')
          }),
        ).rejects.toMatchObject({ code: '42501' })
        await transaction(db.pool, async (c) => {
          await c.query(`SET LOCAL ROLE ${role}`)
          assert.strictEqual((await c.query('SELECT count(*) FROM target')).rows[0].count, '2')
        })
      } finally {
        await db.pool.query(`DROP OWNED BY ${role}`)
        await db.pool.query(`DROP ROLE ${role}`)
      }
      await db.pool.query("UPDATE schema_migration SET sha256='drift'")
      await expect(migrate(db.pool)).rejects.toThrow(/migration_drift/)
    } finally {
      await db.dispose()
    }
  })

  test('real PG exact same-batch/wrong-job selected-attempt cycle pattern (fixture DDL, not catalogue scaffolding)', async () => {
    const db = await isolatedDatabase()
    try {
      await db.pool
        .query(`CREATE TABLE fixture_job(batch_id uuid,id uuid,selected_attempt_id uuid,PRIMARY KEY(batch_id,id));
      CREATE TABLE fixture_attempt(batch_id uuid,job_id uuid,id uuid,PRIMARY KEY(batch_id,job_id,id),FOREIGN KEY(batch_id,job_id) REFERENCES fixture_job(batch_id,id));
      ALTER TABLE fixture_job ADD FOREIGN KEY(batch_id,id,selected_attempt_id) REFERENCES fixture_attempt(batch_id,job_id,id) DEFERRABLE INITIALLY DEFERRED;`)
      const batch = randomUUID(),
        jobA = randomUUID(),
        jobB = randomUUID(),
        attempt = randomUUID()
      await transaction(db.pool, async (c) => {
        await c.query('INSERT INTO fixture_job VALUES ($1,$2,$3),($1,$4,NULL)', [
          batch,
          jobA,
          attempt,
          jobB,
        ])
        await c.query('INSERT INTO fixture_attempt VALUES ($1,$2,$3)', [batch, jobA, attempt])
      })
      await expect(
        transaction(db.pool, (c) =>
          c.query('UPDATE fixture_job SET selected_attempt_id=$1 WHERE id=$2', [attempt, jobB]),
        ),
      ).rejects.toMatchObject({ code: '23503' })
    } finally {
      await db.dispose()
    }
  })
})
