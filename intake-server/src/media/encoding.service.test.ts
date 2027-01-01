import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { idempotencyRecords } from '#/db/schema.ts'
import { keepInserted } from '#test/support/driver-rows.ts'
import { idempotentMedia } from './encoding.service.ts'

const scope = { actorId: 'actor', action: 'media_edit', resourceKey: 'batch', key: 'key' }

/** One command's retained record. */
function store() {
  const records: Record<string, unknown>[] = []
  const { pool } = fakePool([
    { match: 'SET LOCAL search_path', reply: () => [] },
    { match: 'pg_advisory_xact_lock', reply: () => [] },
    { match: /^insert into/, reply: keepInserted(idempotencyRecords, records) },
    {
      match: /^select/,
      reply: () => records.map((row) => [row.semanticBytes, row.semanticDigest, row.responseBytes]),
    },
  ])
  return { client: pool as unknown as PoolClient, records }
}

describe('encoding.service', () => {
  test('a repeated command gives the first result, numbers included, without running again', async () => {
    const { client } = store()
    let runs = 0
    const run = (page: number) =>
      idempotentMedia(client, scope, { page }, async () => ({ revision: String(++runs), page }))

    assert.deepEqual(await run(2), { revision: '1', page: 2 })
    assert.deepEqual(await run(2), { revision: '1', page: 2 })
    assert.strictEqual(runs, 1)
    await expect(run(3)).rejects.toMatchObject({ code: 'payload_conflict' })
  })

  test('a retained result in any other envelope is refused', async () => {
    const { client, records } = store()
    const run = () => idempotentMedia(client, scope, {}, async () => ({ a: 1 }))
    await run()

    for (const response of [
      '[]',
      'null',
      '{"a":1}',
      '{"bytes":"{}","media_encoding":"media-json/2"}',
      '{"bytes":{},"media_encoding":"media-json/1"}',
    ]) {
      records[0]!.responseBytes = Buffer.from(response)
      await expect(run(), response).rejects.toThrow('media_command_authority_invalid')
    }
  })
})
