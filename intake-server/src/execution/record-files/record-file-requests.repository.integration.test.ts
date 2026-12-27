import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test } from 'vitest'
import type { Pool, PoolClient } from 'pg'
import { testCleanup } from '@invimport/test-kit'
import { transaction } from '#/db/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'
import {
  endOpenRequest,
  insertRequest,
  moveRequest,
  selectLatestRequests,
  setOpenRequestStop,
  setQueuedWait,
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

    await by(runner, (client) => setQueuedWait(client, first, 'server_version_unsupported'))
    assert.deepInclude(await latest(), { waitCode: 'server_version_unsupported' })
    await expect(by(api, (client) => setQueuedWait(client, first, null))).rejects.toThrow()
    await by(runner, (client) =>
      moveRequest(client, first, 'queued', { state: 'sending', dispatchSequence: 4n }),
    )
    assert.isNull((await latest()).waitCode)
    assert.deepInclude(await latest(), { id: first, state: 'sending', dispatchSequence: 4n })
    await expect(
      by(runner, (client) =>
        setOpenRequestStop(client, runId, { stopRequested: true, dispatchSequence: 9n }),
      ),
    ).rejects.toThrow()
    await expect(
      by(api, (client) => endOpenRequest(client, first, { state: 'ended', endCode: 'done' })),
    ).rejects.toThrow()
    const { actor } = f.fixture.identity
    await by(api, (client) =>
      setOpenRequestStop(client, runId, { stopRequested: false, actorId: actor }),
    )
    await expect(
      f.fixture.db.pool.query('UPDATE executor_record_file_request SET actor_id = NULL'),
    ).rejects.toThrow('immutable_record_file_request')
    await by(api, (client) =>
      setOpenRequestStop(client, runId, { stopRequested: true, dispatchSequence: 9n }),
    )
    await by(runner, (client) =>
      moveRequest(client, first, 'sending', { state: 'queued', dispatchSequence: 4n }),
    )
    assert.deepInclude(await latest(), { state: 'queued', stopRequested: true })

    await by(runner, (client) =>
      endOpenRequest(client, first, { state: 'ended', endCode: 'stopped' }),
    )
    // Nothing is open, so none of these changes it.
    await by(api, (client) =>
      setOpenRequestStop(client, runId, { stopRequested: true, dispatchSequence: 9n }),
    )
    await by(runner, (client) =>
      moveRequest(client, first, 'queued', { state: 'sending', dispatchSequence: 5n }),
    )
    await by(runner, (client) => endOpenRequest(client, first, { state: 'ended', endCode: 'done' }))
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
