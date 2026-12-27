import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test } from 'vitest'
import type { Pool, PoolClient } from 'pg'
import { testCleanup } from '@invimport/test-kit'
import { transaction } from '#/db/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'
import {
  claimRequest,
  endRequest,
  insertRequest,
  requeueRequest,
  selectLatestRequests,
  stopOpenRequest,
} from './record-file-requests.repository.ts'

useSystemClock()

describe('record-file-requests.repository', () => {
  test('a run has one open request, each role changes only its own part, and an end is final', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const { runId } = await f.reserve()
    const { api, runner } = f.fixture
    const by = <T>({ pool }: { pool: Pool }, act: (client: PoolClient) => Promise<T>) =>
      transaction(pool, act)
    const latest = async () => (await selectLatestRequests(runner.pool, [runId]))[0]!
    const own = { runId, actorId: null, dispatchSequence: 1n }
    const [first, second] = [randomUUID(), randomUUID()]
    assert.deepEqual(await selectLatestRequests(runner.pool, [runId]), [])

    await by(runner, (client) => insertRequest(client, { id: first, ...own }))
    await expect(
      by(api, (client) =>
        insertRequest(client, { ...own, id: second, actorId: f.fixture.identity.actor }),
      ),
    ).rejects.toThrow()

    await by(runner, (client) => claimRequest(client, first, 4n))
    assert.deepInclude(await latest(), { id: first, state: 'sending', dispatchSequence: 4n })
    await expect(by(runner, (client) => stopOpenRequest(client, runId))).rejects.toThrow()
    await expect(by(api, (client) => endRequest(client, first, 'done'))).rejects.toThrow()
    await by(api, (client) => stopOpenRequest(client, runId))
    await by(runner, (client) => requeueRequest(client, first))
    assert.deepInclude(await latest(), { state: 'queued', stopRequested: true })

    await by(runner, (client) => endRequest(client, first, 'stopped'))
    // Nothing is open, so none of these changes it.
    await by(api, (client) => stopOpenRequest(client, runId))
    await by(runner, (client) => claimRequest(client, first, 5n))
    await by(runner, (client) => endRequest(client, first, 'done'))
    assert.deepInclude(await latest(), { state: 'ended', endCode: 'stopped', dispatchSequence: 4n })
    await expect(
      f.fixture.db.pool.query('UPDATE executor_record_file_request SET dispatch_sequence = 9'),
    ).rejects.toThrow('immutable_record_file_request')

    await by(api, (client) =>
      insertRequest(client, { ...own, id: second, actorId: f.fixture.identity.actor }),
    )
    assert.deepInclude(await latest(), { id: second, state: 'queued', stopRequested: false })
  })
})
