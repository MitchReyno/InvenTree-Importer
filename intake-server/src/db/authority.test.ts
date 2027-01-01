import { DecodeError } from '@invimport/contracts/json'
import { StoredDataDamaged } from '#/errors/stored-data-fault.ts'
import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { CommandOptions } from './authority.ts'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import {
  appendEvent,
  CommandPayloadConflict,
  idempotent,
  inStreamOrder,
  retainedResponse,
} from './authority.ts'

const scope = {
  actorId: '11111111-1111-4111-8111-111111111111',
  action: 'capture_edit',
  resourceKey: 'batch-1',
  key: '22222222-2222-4222-8222-222222222222',
}
const STREAM = '33333333-3333-4333-8333-333333333333'

const digestOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest()

/** A command's retained record: rows come back in the order the repository selects them. */
interface Retained {
  semanticBytes: Buffer
  semanticDigest: Buffer
  responseBytes: Buffer
}

/** The idempotency table for one scope, remembering what is inserted as PostgreSQL would. */
function recordStore(initial?: Retained) {
  let record = initial
  const steps: string[] = []
  const pool = fakePool([
    {
      match: 'pg_advisory_xact_lock',
      reply: () => {
        steps.push('lock')
        return []
      },
    },
    {
      match: /^select .*from "idempotency_record"/s,
      reply: () => {
        steps.push('read')
        return record ? [[record.semanticBytes, record.semanticDigest, record.responseBytes]] : []
      },
    },
    {
      match: /^insert into "idempotency_record"/,
      reply: (values) => {
        steps.push('insert')
        const [semanticBytes, semanticDigest, responseBytes] = values.filter(Buffer.isBuffer)
        record = {
          semanticBytes: semanticBytes!,
          semanticDigest: semanticDigest!,
          responseBytes: responseBytes!,
        }
        return []
      },
    },
  ])
  return { ...pool, client: pool.pool as unknown as PoolClient, steps, record: () => record }
}

function retained(payload: string, response: string): Retained {
  const semanticBytes = Buffer.from(payload)
  return {
    semanticBytes,
    semanticDigest: digestOf(semanticBytes),
    responseBytes: Buffer.from(response),
  }
}

describe('authority', () => {
  test('a new command locks its scope, works once and retains its canonical bytes', async () => {
    const store = recordStore()
    const result = await idempotent(store.client, scope, { b: 2, a: 1 }, async () => {
      store.steps.push('work')
      return { revision: '2', id: 'x' }
    })

    assert.deepEqual(result, { revision: '2', id: 'x' })
    assert.deepEqual(store.steps, ['lock', 'read', 'work', 'insert'])
    assert.strictEqual(store.record()!.semanticBytes.toString(), '{"a":1,"b":2}')
    assert.isTrue(store.record()!.semanticDigest.equals(digestOf(Buffer.from('{"a":1,"b":2}'))))
    assert.strictEqual(store.record()!.responseBytes.toString(), '{"id":"x","revision":"2"}')
  })

  test('the same payload in another key order replays the response without working again', async () => {
    const store = recordStore()
    let works = 0
    const work = async () => {
      works += 1
      return { run: works }
    }
    await idempotent(store.client, scope, { a: 1, b: 2 }, work)
    const replay = await idempotent(store.client, scope, { b: 2, a: 1 }, work)

    assert.deepEqual(replay, { run: 1 })
    assert.strictEqual(works, 1)
  })

  test('a different payload under the key is a conflict, and nothing runs', async () => {
    const store = recordStore(retained('{"a":1}', '{"ok":true}'))
    const work = async () => assert.fail('work ran')

    await expect(idempotent(store.client, scope, { a: 2 }, work)).rejects.toBeInstanceOf(
      CommandPayloadConflict,
    )
    await expect(retainedResponse(store.client, scope, { a: 2 })).rejects.toMatchObject({
      code: 'payload_conflict',
      name: 'CommandPayloadConflict',
    })
    assert.notInclude(store.steps, 'insert')
  })

  test('retained bytes that no longer match their digest are refused, not replayed', async () => {
    const damaged = { ...retained('{"a":1}', '{"ok":true}'), semanticDigest: Buffer.alloc(32) }
    const work = async () => assert.fail('work ran')

    for (const run of [
      (client: PoolClient) => idempotent(client, scope, { a: 1 }, work),
      (client: PoolClient) => retainedResponse(client, scope, { a: 1 }),
    ]) {
      await expect(run(recordStore(damaged).client)).rejects.toThrow('retained_bytes_corrupt')
    }
  })

  test('damaged stored data met by the work is refused for this attempt, with the fault as its cause', async () => {
    const faults = [new DecodeError('retained_bytes_corrupt'), new StoredDataDamaged('run_missing')]
    for (const fault of faults) {
      const store = recordStore()
      const run = (options?: CommandOptions) =>
        idempotent(store.client, scope, {}, () => Promise.reject(fault), options)

      await expect(run()).rejects.toMatchObject({
        code: 'stored_data_damaged',
        statusCode: 409,
        cause: fault,
      })
      // Something was saved or done before the call, so the fault stays a failure.
      await expect(run({ afterEffect: true })).rejects.toBe(fault)
      assert.isUndefined(store.record())
    }
  })

  test('work that fails retains nothing', async () => {
    const store = recordStore()
    const failure = new Error('domain')

    await expect(
      idempotent(store.client, scope, {}, async () => {
        throw failure
      }),
    ).rejects.toBe(failure)
    assert.isUndefined(store.record())
  })

  test('the early read takes no lock and finds the response, or undefined for a new key', async () => {
    const found = recordStore(retained('{"a":1}', '{"ok":true}'))

    assert.deepEqual(await retainedResponse(found.client, scope, { a: 1 }), { ok: true })
    assert.deepEqual(found.steps, ['read'])
    assert.isUndefined(await retainedResponse(recordStore().client, scope, { a: 1 }))
  })

  test('scopes that join to the same text still take different locks', async () => {
    const locked: unknown[] = []
    for (const parts of [
      { action: 'a', resourceKey: 'b:c' },
      { action: 'a:b', resourceKey: 'c' },
    ]) {
      const store = recordStore()
      await idempotent(store.client, { ...scope, ...parts }, {}, async () => null)
      locked.push(store.queries[0]!.values[0])
    }

    assert.strictEqual(locked[0], `["${scope.actorId}","a","b:c","${scope.key}"]`)
    assert.notStrictEqual(locked[0], locked[1])
  })

  test('publications sort by stream in code-unit order without changing the input', () => {
    const given = [
      { streamId: 'b', n: 1 },
      { streamId: 'a', n: 2 },
      { streamId: 'b', n: 3 },
      { streamId: '9', n: 4 },
    ]
    const before = [...given]

    assert.deepEqual(
      inStreamOrder(given).map((entry) => entry.n),
      [4, 2, 1, 3],
    )
    assert.deepEqual(given, before)
  })

  test('an event takes the next sequence, past the safe integer range, with canonical bytes', async () => {
    const head = 9007199254740993n
    const { pool, queries } = fakePool([
      { match: /^update "ui_stream"/, reply: () => [[head.toString()]] },
      { match: /^insert into "ui_event"/, reply: () => [] },
    ])
    const sequence = await appendEvent(pool as unknown as PoolClient, STREAM, 'capture_changed', {
      b: '1',
      a: '2',
    })

    assert.strictEqual(sequence, '9007199254740993')
    const inserted = queries[1]!.values
    assert.include(inserted.map(String), '9007199254740993')
    assert.include(inserted, STREAM)
    assert.include(inserted, 'capture_changed')
    assert.strictEqual(inserted.find(Buffer.isBuffer)!.toString(), '{"a":"2","b":"1"}')
  })

  test('a missing stream refuses before any event is written', async () => {
    const { pool, queries } = fakePool([{ match: /^update "ui_stream"/, reply: () => [] }])

    await expect(
      appendEvent(pool as unknown as PoolClient, STREAM, 'capture_changed', {}),
    ).rejects.toThrow('stream_missing')
    assert.lengthOf(queries, 1)
  })
})
