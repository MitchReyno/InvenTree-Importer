import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'

useSystemClock()

describe('0004 manual review migration', () => {
  test('0004 upgrades retained native capture identity unchanged and rejects every conflicting existing binding', async () => {
    for (const damage of ['none', 'namespace', 'actor', 'original_key']) {
      const db = await isolatedDatabase({ migrate: false })
      try {
        for (const name of ['0001_foundation.sql', '0002_capture.sql', '0003_executor.sql']) {
          await db.pool.query(
            await readFile(new URL(`../../migrations/${name}`, import.meta.url), 'utf8'),
          )
        }
        const identity = await seedAuthority(db.pool)
        const sourceId = randomUUID()
        const actorId = damage === 'actor' ? randomUUID() : identity.actor
        if (actorId !== identity.actor) {
          await db.pool.query('INSERT INTO operator VALUES($1,$2,$3)', [
            actorId,
            'development',
            `fixture-${actorId}`,
          ])
        }
        await db.pool.query(
          'INSERT INTO capture_source(id,namespace_key,created_by) VALUES($1,$2,$3)',
          [
            sourceId,
            damage === 'namespace' ? `foreign:${sourceId}` : `native_batch:${sourceId}`,
            actorId,
          ],
        )
        const streamId = randomUUID()
        await db.pool.query('INSERT INTO ui_stream(id,stream_key) VALUES($1,$2)', [
          streamId,
          `upgrade:${streamId}`,
        ])
        await db.pool.query(
          'INSERT INTO capture_batch(id,source_id,actor_id,target_id,target_context_id,stream_id,title) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [
            randomUUID(),
            sourceId,
            identity.actor,
            identity.target,
            identity.context,
            streamId,
            'Retained before T04',
          ],
        )
        if (damage === 'original_key') {
          await db.pool.query('INSERT INTO executor_source VALUES($1,$2,$3)', [
            identity.target,
            sourceId,
            randomUUID(),
          ])
        }
        const migration = await readFile(
          new URL('../../migrations/0004_manual_review.sql', import.meta.url),
          'utf8',
        )
        const client = await db.pool.connect()
        try {
          await client.query('BEGIN')
          if (damage === 'none') {
            await client.query(migration)
            assert.deepEqual(
              (await client.query('SELECT target_id,source_id,original_key FROM executor_source'))
                .rows,
              [{ target_id: identity.target, source_id: sourceId, original_key: sourceId }],
            )
          } else {
            await expect(client.query(migration)).rejects.toThrow(/native_source_backfill_conflict/)
          }
          await client.query('ROLLBACK')
        } finally {
          await client.query('ROLLBACK').catch(() => undefined)
          client.release()
        }
      } finally {
        await db.dispose()
      }
    }
  })
})
