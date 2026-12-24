import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { appendSessionOutbox, lastStatusAt, latestStatuses } from './outbox.service.ts'

useSystemClock()

describe('a session’s outbox', () => {
  const SESSION = '40000000-0000-4000-8000-000000000001'
  const OTHER = '40000000-0000-4000-8000-000000000002'
  const status = (text: string) => ({ kind: 'status' as const, payload: { text } })

  /** An outbox whose last entry has this sequence, or none. */
  const outbox = (last?: string) =>
    fakePool([
      { match: 'for update', reply: () => [[SESSION]] },
      { match: 'order by', reply: () => (last ? [[last]] : []) },
      { match: 'insert into "agent_session_outbox"', reply: () => [] },
    ])

  test('entries count up from one without a gap, with the session locked first', async () => {
    for (const [last, next] of [
      [undefined, 1n],
      ['41', 42n],
    ] as const) {
      const { pool, queries, unknown } = outbox(last)
      const seq = await appendSessionOutbox(await pool.connect(), SESSION, status('Reading'))
      assert.strictEqual(seq, next)
      assert.isEmpty(unknown)
      assert.match(queries[0].text, /for update/)
      assert.isTrue(queries[2].values.some((value) => String(value) === String(next)))
    }
  })

  test('an entry the contract refuses is never stored', async () => {
    const { pool, queries } = outbox()
    const refused = await appendSessionOutbox(await pool.connect(), SESSION, status('')).catch(
      (error: unknown) => error,
    )
    assert.instanceOf(refused, Error)
    assert.isFalse(queries.some(({ text }) => text.startsWith('insert')))
  })

  test('a status line’s time is the database’s, and a silent session has none', async () => {
    const said = fakePool([{ match: 'order by', reply: () => [['2026-11-06 09:00:00+00']] }])
    const at = await lastStatusAt(await said.pool.connect(), SESSION)
    assert.strictEqual(at?.toISOString(), '2026-11-06T09:00:00.000Z')
    const { pool } = outbox()
    assert.isUndefined(await lastStatusAt(await pool.connect(), SESSION))
  })

  test('each session’s newest status is given by session', async () => {
    const { pool } = fakePool([
      {
        match: 'distinct on',
        reply: () => [
          [SESSION, { text: 'Reading' }, '2026-11-06 09:00:00+00', '4'],
          [OTHER, { text: 'Comparing' }, '2026-11-06 09:01:00+00', '9'],
        ],
      },
    ])
    assert.deepEqual(
      await latestStatuses(pool, [SESSION, OTHER]),
      new Map([
        [SESSION, { text: 'Reading', at: '2026-11-06T09:00:00.000Z', seq: '4' }],
        [OTHER, { text: 'Comparing', at: '2026-11-06T09:01:00.000Z', seq: '9' }],
      ]),
    )
  })

  test('no sessions means no read', async () => {
    const { pool, queries } = fakePool([])
    assert.isEmpty(await latestStatuses(pool, []))
    assert.isEmpty(queries)
  })
})
