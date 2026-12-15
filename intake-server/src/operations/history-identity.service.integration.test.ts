import { useSystemClock } from '#test/support/clocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { manualFixture } from '#test/support/manual.ts'
import { readHistoryId } from '#/operations/history-identity.service.ts'
import { describe } from 'node:test'

useSystemClock()

describe('history-identity', () => {
  test('the web role reads the history identity and cannot write it; it has exactly one row', async () => {
    const fixture = await manualFixture()
    try {
      const id = await readHistoryId(fixture.api.pool)
      assert.equal(id, await readHistoryId(fixture.db.pool))
      for (const statement of [
        'UPDATE history_identity SET id=gen_random_uuid()',
        'DELETE FROM history_identity',
        'INSERT INTO history_identity(singleton,id) VALUES (false,gen_random_uuid())',
      ]) {
        await assert.rejects(fixture.api.pool.query(statement), { code: '42501' }, statement)
      }
      // Even its owner can't add a second history.
      await assert.rejects(
        fixture.db.pool.query('INSERT INTO history_identity(id) VALUES (gen_random_uuid())'),
        { code: '23505' },
      )
      await assert.rejects(
        fixture.db.pool.query(
          'INSERT INTO history_identity(singleton,id) VALUES (false,gen_random_uuid())',
        ),
        { code: '23514' },
      )
      assert.equal(await readHistoryId(fixture.api.pool), id)
    } finally {
      await fixture.dispose()
    }
  })
})
