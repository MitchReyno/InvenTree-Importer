import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { issue } from './model.ts'
import { readableRunIds, redactRuns } from './run-access.service.ts'

const config = { actorId: 'actor', targetContextId: 'context' }

/** The run read, returning the runs this actor may see. */
function runs(...readable: string[]) {
  const fake = fakePool([{ match: 'from "executor_run"', reply: () => readable.map((id) => [id]) }])
  return { ...fake, client: fake.pool as unknown as PoolClient }
}

describe('run-access.service', () => {
  test('an issue keeps a run the operator may read and loses any other, but still blocks', async () => {
    const issues = [
      issue('history', 'Theirs.', 'lot-1', 'theirs'),
      issue('history', 'Mine.', 'lot-2', 'mine'),
      issue('other', 'No run.'),
    ]
    const redacted = await redactRuns(runs('mine').client, config, issues)

    assert.deepEqual(redacted, [{ ...issues[0]!, run_id: null }, issues[1]!, issues[2]!])
    assert.strictEqual(issues[0]!.run_id, 'theirs')
  })

  test('with no run named nothing is read', async () => {
    const store = runs()

    assert.strictEqual((await readableRunIds(store.client, config, [])).size, 0)
    assert.deepEqual(await redactRuns(store.client, config, [issue('other', 'No run.')]), [
      issue('other', 'No run.'),
    ])
    assert.deepEqual(store.queries, [])
  })
})
