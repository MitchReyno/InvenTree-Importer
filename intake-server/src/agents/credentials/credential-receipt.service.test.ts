import type { Pool } from 'pg'
import { DecodeError } from '@invimport/contracts/json'
import { deferred } from '@invimport/test-kit'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { CommandPayloadConflict } from '#/db/authority.ts'
import { StoredDataRefusal } from '#/errors/stored-data-fault.ts'
import { ProcessingError } from '#/processing/model.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { beforeCredentialDeadline, credentialReceipt } from './credential-receipt.service.ts'

const DEADLINE = 1000

function database(t: Parameters<typeof useClock>[0], commit: () => Promise<[]> = async () => []) {
  const time = manualClock()
  useClock(t, time.clock)
  const fake = fakePool([
    { match: 'BEGIN', reply: () => [] },
    { match: 'COMMIT', reply: commit },
  ])
  const statements = () => fake.queries.map(({ text }) => text)
  return { time, ...fake, pool: fake.pool as unknown as Pool, statements }
}

const unavailable = { code: 'credential_unavailable', statusCode: 503 }

describe('credential-receipt.service', () => {
  test('work past its deadline is refused, before it starts or once it returns', async (t) => {
    const { time } = database(t)
    let started = false

    await expect(beforeCredentialDeadline(0, async () => (started = true))).rejects.toMatchObject(
      unavailable,
    )
    assert.isFalse(started)
    await expect(
      beforeCredentialDeadline(DEADLINE, async () => time.stepNow(DEADLINE)),
    ).rejects.toMatchObject(unavailable)
    assert.strictEqual(await beforeCredentialDeadline(2 * DEADLINE, async () => 'done'), 'done')
    assert.isUndefined(time.nextAt())
  })

  test('work that stalls is given up at its deadline', async (t) => {
    const { time } = database(t)
    const stalled = beforeCredentialDeadline(DEADLINE, () => deferred<void>().promise)

    time.advance(DEADLINE)

    await expect(stalled).rejects.toMatchObject(unavailable)
  })

  test('a lookup needs no transaction, and a change commits one', async (t) => {
    const lookup = database(t)
    assert.strictEqual(await credentialReceipt(lookup.pool, DEADLINE, 'lookup', async () => 1), 1)
    assert.deepEqual(lookup.statements(), [])

    const change = database(t)
    assert.strictEqual(await credentialReceipt(change.pool, DEADLINE, 'local', async () => 2), 2)
    assert.deepEqual(change.statements(), ['BEGIN', 'COMMIT'])
    assert.deepEqual(
      change.releases.map(({ discarded }) => discarded),
      [undefined],
    )
  })

  test('a failure discards the connection and says whether the outcome is known', async (t) => {
    const broken = () => Promise.reject(new Error('connection lost'))
    for (const [phase, work, expected] of [
      ['local', broken, unavailable],
      ['acknowledged', broken, { code: 'credential_outcome_unknown', statusCode: 503 }],
      [
        'local',
        () => Promise.reject(new CommandPayloadConflict()),
        { code: 'payload_conflict', statusCode: 409 },
      ],
      [
        'acknowledged',
        () => Promise.reject(new ProcessingError('hold_expired', 409)),
        { code: 'hold_expired', statusCode: 409 },
      ],
    ] as const) {
      const { pool, releases, statements } = database(t)
      await expect(credentialReceipt(pool, DEADLINE, phase, work)).rejects.toMatchObject(expected)
      assert.deepEqual(statements(), ['BEGIN'])
      assert.isOk(releases[0]!.discarded)
    }
  })

  test('a damaged receipt keeps its fault as the cause, so the answer is logged', async (t) => {
    const fault = new DecodeError('retained_bytes_corrupt')
    for (const phase of ['lookup', 'local', 'acknowledged'] as const) {
      // `idempotent` has turned a fault in a command's work into a refusal already.
      for (const thrown of [fault, new StoredDataRefusal(fault)]) {
        const { pool } = database(t)
        const failed = credentialReceipt(pool, DEADLINE, phase, () => Promise.reject(thrown))
        await expect(failed).rejects.toMatchObject({
          statusCode: 503,
          cause: { code: 'stored_data_damaged', cause: fault },
        })
      }
    }
  })

  test('a commit whose reply is lost leaves the outcome unknown', async (t) => {
    const { pool, releases } = database(t, () => Promise.reject(new Error('connection lost')))

    await expect(
      credentialReceipt(pool, DEADLINE, 'acknowledged', async () => 1),
    ).rejects.toMatchObject({ code: 'credential_outcome_unknown' })
    assert.isOk(releases[0]!.discarded)
  })

  test('a connection that errored after its work is not used again', async (t) => {
    const { pool, clients, releases } = database(t)

    await credentialReceipt(pool, DEADLINE, 'lookup', async () => {
      clients[0]!.emit('error', new Error('reset'))
    })

    assert.isOk(releases[0]!.discarded)
  })
})
