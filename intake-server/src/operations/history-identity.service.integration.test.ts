import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { manualFixture } from '#test/support/manual.ts'
import { readHistoryId } from '#/operations/history-identity.service.ts'

useSystemClock()

describe('history-identity', () => {
  test('the web role reads the history identity and cannot write it; it has exactly one row', async () => {
    const fixture = await manualFixture()
    try {
      const id = await readHistoryId(fixture.api.pool)
      assert.strictEqual(id, await readHistoryId(fixture.db.pool))
      for (const statement of [
        'UPDATE history_identity SET id=gen_random_uuid()',
        'DELETE FROM history_identity',
        'INSERT INTO history_identity(singleton,id) VALUES (false,gen_random_uuid())',
      ]) {
        await expect(fixture.api.pool.query(statement), statement).rejects.toMatchObject({
          code: '42501',
        })
      }
      // Even its owner can't add a second history.
      await expect(
        fixture.db.pool.query('INSERT INTO history_identity(id) VALUES (gen_random_uuid())'),
      ).rejects.toMatchObject({ code: '23505' })
      await expect(
        fixture.db.pool.query(
          'INSERT INTO history_identity(singleton,id) VALUES (false,gen_random_uuid())',
        ),
      ).rejects.toMatchObject({ code: '23514' })
      assert.strictEqual(await readHistoryId(fixture.api.pool), id)
    } finally {
      await fixture.dispose()
    }
  })
})
