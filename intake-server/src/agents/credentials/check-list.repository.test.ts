import { assert, describe, test } from 'vitest'
import type { PoolClient } from 'pg'
import { fakePool } from '@invimport/test-kit/fake-pool'
import {
  checkList,
  insertCheckList,
  publishCheckList,
  removeSpentCheckLists,
} from './check-list.repository.ts'

const kind = { provider: 'claude', authentication: 'api_key' } as const
const version = 'a'.repeat(32)
const models = [
  {
    id: 'claude-opus-5-5',
    name: 'Opus 5.5',
    older: false,
    default: false,
    efforts: [],
    default_effort: null,
    usable: null,
  },
]

describe('check-list.repository', () => {
  test('a list is written once as JSON, and read back by its version or as none', async () => {
    const { pool, queries } = fakePool([
      { match: 'INSERT INTO agent_credential_check_list', reply: () => [] },
      {
        match: 'SELECT models FROM agent_credential_check_list',
        reply: ([id]) => (id === version ? [{ models }] : []),
      },
    ])
    await insertCheckList(pool, kind, version, models)

    assert.match(queries[0]!.text, /ON CONFLICT \(version_id\) DO NOTHING/)
    assert.deepEqual(queries[0]!.values, [version, 'claude', 'api_key', JSON.stringify(models)])
    assert.deepEqual(await checkList(pool, version), models)
    assert.isNull(await checkList(pool, 'b'.repeat(32)))
  })

  test('publishing names the kind and version, and never replaces a later list', async () => {
    const { pool, queries } = fakePool([{ match: 'agent_vm_model_catalog', reply: () => [] }])
    await publishCheckList(pool as unknown as PoolClient, kind, version)

    assert.deepEqual(queries[0]!.values, ['claude', 'api_key', version])
    assert.match(queries[0]!.text, /WHERE c\.read_at IS NULL OR c\.read_at < EXCLUDED\.read_at/)
  })

  test('clean-up removes lists of deleted holds and lists no hold named within ten minutes', async () => {
    const { pool, queries } = fakePool([
      { match: 'DELETE FROM agent_credential_check_list', reply: () => [] },
    ])
    await removeSpentCheckLists(pool)

    assert.match(queries[0]!.text, /h\.state='deleted'/)
    assert.match(queries[0]!.text, /interval '10 minutes'/)
  })
})
