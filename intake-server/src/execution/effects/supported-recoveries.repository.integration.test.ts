import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { transaction } from '#/db/database.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'
import {
  selectNamedRecords,
  selectRunSupportedRecoveryKinds,
  selectSupportedRecoveries,
  selectSupportedRecoveryKinds,
} from './supported-recoveries.repository.ts'

useSystemClock()

describe('supported-recoveries.repository', () => {
  test('a run’s selections are read by ID, and its named records are its own', async (t) => {
    const f = await fifthEffectsFixture()
    testCleanup(t).after(() => f.dispose())
    const { pool } = f.fixture.apply
    const { runId } = await f.reserve()
    await f.fixture.fake.fault('drop_response')
    await f.apply(runId)
    const key = f.capture.a.id
    assert.deepEqual(await selectNamedRecords(pool, runId), [])

    const id = await f.recover(runId, key, { kind: 'name_record', remotePk: '812' })

    assert.deepEqual(await selectNamedRecords(pool, runId), [
      { operationKey: key, remotePk: '812' },
    ])
    assert.deepEqual(await selectNamedRecords(pool, randomUUID()), [])
    const [kept] = await selectSupportedRecoveries(pool, [id])
    assert.deepInclude(kept, { id, runId, operationKey: key, kind: 'name_record' })
    assert.deepEqual(await selectRunSupportedRecoveryKinds(pool, runId, [id]), [
      { kind: 'name_record' },
    ])
    const kinds = (run: string) =>
      transaction(pool, (client) => selectSupportedRecoveryKinds(client, run, [id]))
    assert.deepEqual(await kinds(runId), [{ operationKey: key, kind: 'name_record' }])
    assert.deepEqual(await kinds(randomUUID()), [])
  })
})
