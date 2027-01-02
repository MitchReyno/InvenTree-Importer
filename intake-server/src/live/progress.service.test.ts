import { testId } from '@invimport/contracts/testing'
import { LIVE_MAX_PROGRESS_FRAMES, LIVE_PROGRESS_ENTRIES } from '@invimport/contracts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { decodeHistoryCursor } from '#/agents/tools/history.service.ts'
import { windowProgress } from './progress.service.ts'

const BATCH = testId('1', 1)
const OTHER_BATCH = testId('1', 2)
const A = testId('4', 1)
const B = testId('4', 2)

type Line = { session: string; seq: string; minute?: number }

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString()

/** The event `status` appends in agents/tools/handlers.service.ts, or one naming something else. */
const event = (named: unknown, kind = 'session_status') => ({
  kind,
  payload: Buffer.from(JSON.stringify(named)),
})

const announces = ({ session, seq }: Line) => event({ batch_id: BATCH, session_id: session, seq })

/** PostgreSQL holding these lines, with `own` the sessions of the batch. */
function progressOf(events: ReturnType<typeof event>[], lines: Line[], own = [A, B]) {
  const store = fakePool([
    {
      match: 'FROM public.processing_attempt',
      reply: ([, ids]) => (ids as string[]).filter((id) => own.includes(id)).map((id) => ({ id })),
    },
    {
      match: 'public.agent_session_outbox',
      reply: ([sessions, seqs]) =>
        lines
          .filter(({ session, seq }) =>
            (sessions as string[]).some(
              (id, index) => id === session && (seqs as string[])[index] === seq,
            ),
          )
          .map(({ session, seq, minute = Number(seq) }) => ({
            session_id: session,
            seq,
            text: `Line ${seq}`,
            created_at: new Date(at(minute)),
          })),
    },
  ])

  return windowProgress(store.pool, BATCH, events)
}

useSystemClock()

describe('progress.service', () => {
  test('a session’s newest line is sent, with how far down its history the window reached', async () => {
    const lines = ['7', '9', '8'].map((seq) => ({ session: A, seq }))
    const { sessions, statusCovered } = await progressOf(lines.map(announces), lines)

    assert.isTrue(statusCovered)
    assert.lengthOf(sessions, 1)
    assert.deepEqual(sessions[0]!.status, { seq: '9', text: 'Line 9', at: at(9) })
    assert.deepEqual(decodeHistoryCursor(sessions[0]!.min_sort!), {
      at: at(7),
      stream: 1,
      attemptId: A,
      seq: '7',
    })
    assert.deepEqual(
      sessions[0]!.entries.map(({ id, summary }) => [id, summary]),
      ['7', '8', '9'].map((seq) => [`outbox:${A}:${seq}`, `Line ${seq}`]),
    )
  })

  test('sequences past the safe integer range are compared exactly', async () => {
    const lines = ['9007199254740993', '9007199254740992'].map((seq) => ({
      session: A,
      seq,
      minute: 1,
    }))
    const { sessions } = await progressOf(lines.map(announces), lines)

    assert.strictEqual(sessions[0]!.status!.seq, '9007199254740993')
    assert.strictEqual(decodeHistoryCursor(sessions[0]!.min_sort!).seq, '9007199254740992')
  })

  test('a burst keeps its newest summaries, and is still covered', async () => {
    const lines = Array.from({ length: LIVE_PROGRESS_ENTRIES + 4 }, (_, index) => ({
      session: index % 2 === 0 ? A : B,
      seq: String(index + 1),
    }))
    const { sessions, statusCovered } = await progressOf(lines.map(announces), lines)
    const sent = sessions.flatMap(({ entries }) => entries.map(({ summary }) => summary))

    assert.isTrue(statusCovered)
    assert.sameMembers(
      sent,
      lines.slice(-LIVE_PROGRESS_ENTRIES).map(({ seq }) => `Line ${seq}`),
    )
  })

  test('a line that can’t be sent leaves the window uncovered, with the others still sent', async () => {
    const line = { session: A, seq: '3' }
    const cases: [string, ReturnType<typeof event>, string[]?][] = [
      ['its row is missing', announces({ session: A, seq: '4' })],
      ['its session is another batch’s', announces({ session: B, seq: '3' }), [A]],
      ['it names another batch', event({ batch_id: OTHER_BATCH, session_id: B, seq: '3' })],
      ['it names no row, as before lines were named', event({})],
      ['its name is not one', event({ batch_id: BATCH, session_id: 'x', seq: '3' })],
      ['its place is past any row', announces({ session: B, seq: '9999999999999999999' })],
      ['its bytes are damaged', { kind: 'session_status', payload: Buffer.from('{"batch_id":') }],
      ['its bytes say nothing', event(null)],
    ]
    for (const [name, broken, own] of cases) {
      const stored = [line, { session: B, seq: '3' }]
      const { sessions, statusCovered } = await progressOf([announces(line), broken], stored, own)
      assert.isFalse(statusCovered, name)
      assert.deepEqual(
        sessions.map(({ session_id }) => session_id),
        [A],
        name,
      )
    }
  })

  test('a line left out is logged once, until a window has every line again', async (t) => {
    const line = { session: A, seq: '3' }
    // Another test may have left the batch failing.
    await progressOf([announces(line)], [line])
    const logs = captureLogs(t)
    const damaged = { kind: 'session_status', payload: Buffer.from('{"batch_id":') }
    await progressOf([damaged], [])
    await progressOf([announces(line), damaged], [line])
    await progressOf([announces(line)], [line])

    assert.deepEqual(
      logs.records.map(({ event, batch_id, announced, found }) => [
        event,
        batch_id,
        announced,
        found,
      ]),
      [
        ['live_status_left_out', BATCH, 1, 0],
        ['live_status_complete_again', BATCH, undefined, undefined],
      ],
    )
  })

  test('more sessions than a window may announce are cut short and uncovered', async () => {
    const lines = Array.from({ length: LIVE_MAX_PROGRESS_FRAMES + 1 }, (_, index) => ({
      session: testId('5', index + 1),
      seq: '1',
    }))
    const { sessions, statusCovered } = await progressOf(
      lines.map(announces),
      lines,
      lines.map(({ session }) => session),
    )

    assert.lengthOf(sessions, LIVE_MAX_PROGRESS_FRAMES)
    assert.isFalse(statusCovered)
  })

  test('a window with no status line reads nothing', async () => {
    const changed = { kind: 'capture_changed', payload: null }
    const store = fakePool([])

    assert.deepEqual(await windowProgress(store.pool, BATCH, [changed]), {
      sessions: [],
      statusCovered: false,
    })
    assert.lengthOf(store.queries, 0)
  })
})
