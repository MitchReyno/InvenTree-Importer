import type { RawOutputCaptureDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { Pool } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { readRawOutputList, readRawOutputTurn } from './reads.service.ts'

const CONFIG = FAKE_BINDING as unknown as ProcessingConfig
const ATTEMPT = testId('a', 1)
const CAPTURED = new Date('2026-01-01T00:00:00.000Z')

interface Stored {
  turn: string
  provider: string
  settled_state: string
  captured_at: unknown
  meta: string
  capture: string
}

/** A stream kept whole. */
const whole = (text: string) => {
  const bytes = Buffer.byteLength(text)
  return { text, bytes_read: bytes, bytes_kept: bytes, bytes_omitted: 0, bytes_refused: 0 }
}

/** A turn's record, as `serialize` in `storage.service.ts` writes one. */
function stored(turn: number, change: Partial<Stored> = {}, output: object = {}): Stored {
  const { stdout, stderr, ...flags } = {
    stdout: { ...whole('{"type":"result"}'), lines_read: 1, lines_omitted: 0 },
    stderr: whole('warning'),
    redactions: 0,
    incomplete: false,
    ...output,
  } as RawOutputCaptureDto
  const { text: out, ...outTotals } = stdout
  const { text: err, ...errTotals } = stderr
  return {
    turn: String(turn),
    provider: 'claude',
    settled_state: 'failed',
    captured_at: CAPTURED,
    meta: JSON.stringify({ stdout: outTotals, stderr: errTotals, ...flags }),
    capture: JSON.stringify({ stdout: out, stderr: err }),
    ...change,
  }
}

/** The operator's session after `turns` turns, whose records PostgreSQL's own conditions let through. */
function world(turns: number, records: Stored[], failures: string[] = []) {
  const { queries, ...fake } = fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK|SET TRANSACTION)/, reply: () => [] },
    // `selectScopedTurnCount`
    {
      match: 'SELECT session.turn_count',
      reply: (values) => {
        const { actorId, targetId, targetContextId } = FAKE_BINDING
        const owner = [ATTEMPT, actorId, targetId, targetContextId]
        return owner.every((id, index) => id === values[index])
          ? [{ turn_count: String(turns) }]
          : []
      },
    },
    // `selectRawOutputTurn`, then `selectRawOutputList`
    {
      match: 'captured_at, meta, capture',
      reply: (values) => records.filter(({ turn }) => turn === values.at(-1)),
    },
    {
      match: 'captured_at, meta',
      reply: (values) => {
        const [first, last] = values.slice(-2).map(Number) as [number, number]
        return records
          .filter(({ turn }) => Number(turn) >= first && Number(turn) <= last)
          .map(({ capture: _text, ...row }) => row)
      },
    },
    // `selectFailureTurn`
    {
      match: 'FROM agent_session_failure',
      reply: ([, turn]) => failures.filter((id) => id === turn).map((id) => ({ turn_count: id })),
    },
  ])
  const pool = fake.pool as unknown as Pool
  return {
    queries,
    list: (attempt = ATTEMPT, config = CONFIG) => readRawOutputList(pool, config, attempt),
    turn: (number: number, config = CONFIG) =>
      readRawOutputTurn(pool, config, ATTEMPT, BigInt(number)),
  }
}

const notFound = { code: 'raw_output_not_found', statusCode: 404 }

describe('reads.service', () => {
  describe('the list of turns', () => {
    test('has every turn, newest first, kept or not, and never their text', async () => {
      const { list, queries } = world(3, [stored(1), stored(3)])

      const { turn_count, turns } = await list()

      assert.strictEqual(turn_count, '3')
      assert.deepEqual(
        turns.map(({ available, turn }) => [turn, available]),
        [
          ['3', true],
          ['2', false],
          ['1', true],
        ],
      )
      assert.deepInclude(turns[0], {
        provider: 'claude',
        settled_state: 'failed',
        captured_at: '2026-01-01T00:00:00.000Z',
      })
      assert.isFalse(queries.some(({ text }) => /\bcapture\b/.test(text)))
    })

    test('stops at the newest fifty', async () => {
      const { turns } = await world(60, []).list()

      assert.deepEqual([turns.length, turns[0]!.turn, turns.at(-1)!.turn], [50, '60', '11'])
    })

    test('names the turn that failed only when it is the latest', async () => {
      assert.strictEqual((await world(2, [], ['2']).list()).failure_turn, '2')
      assert.notProperty(await world(2, [], ['1']).list(), 'failure_turn')
    })

    test('a session that has not run has no turns', async () => {
      assert.deepEqual(await world(0, []).list(), { turn_count: '0', turns: [] })
    })

    test('a record the writer would never have stored is not available', async () => {
      const damaged = [
        { provider: 'other' },
        { settled_state: 'running' },
        { meta: '{' },
        { meta: '{}' },
      ]
      for (const change of damaged) {
        const { turns } = await world(1, [stored(1, change)]).list()
        assert.deepEqual(turns, [{ turn: '1', available: false }], JSON.stringify(change))
      }
    })
  })

  describe('one turn', () => {
    test('has the text of both its streams', async () => {
      assert.deepInclude(await world(2, [stored(2)]).turn(2), {
        turn: '2',
        available: true,
        stdout: '{"type":"result"}',
        stderr: 'warning',
      })
    })

    test('with no record kept is unavailable, and one never run is not found', async () => {
      const { turn } = world(2, [stored(2)])

      assert.deepEqual(await turn(1), { turn: '1', available: false })
      await expect(turn(0)).rejects.toMatchObject(notFound)
      await expect(turn(3)).rejects.toMatchObject(notFound)
    })

    test('text that is not exactly the two streams is not passed on', async () => {
      for (const capture of [
        '{',
        'null',
        '"text"',
        '[]',
        '{"stdout":""}',
        '{"stdout":"","stderr":"","note":""}',
        '{"stdout":1,"stderr":""}',
      ]) {
        assert.deepEqual(
          await world(1, [stored(1, { capture })]).turn(1),
          { turn: '1', available: false },
          capture,
        )
      }
    })

    test('a record marked withheld is shown only if it holds no text', async () => {
      const none = { ...whole(''), bytes_read: 10, bytes_omitted: 10 }
      const withheld = {
        stdout: { ...none, lines_read: 1, lines_omitted: 0 },
        stderr: none,
        withheld: 'credentials_unestablished',
      }
      const text = JSON.stringify({ stdout: 'left behind', stderr: '' })

      assert.isTrue((await world(1, [stored(1, {}, withheld)]).turn(1)).available)
      assert.isFalse((await world(1, [stored(1, { capture: text }, withheld)]).turn(1)).available)
    })
  })

  test('another operator’s, target’s or context’s session is not found', async () => {
    const { list, turn } = world(1, [stored(1)])

    for (const key of ['actorId', 'targetId', 'targetContextId']) {
      const other = { ...CONFIG, [key]: testId('9', 9) }
      await expect(list(ATTEMPT, other)).rejects.toMatchObject(notFound)
      await expect(turn(1, other)).rejects.toMatchObject(notFound)
    }
    await expect(list(testId('a', 2))).rejects.toMatchObject(notFound)
  })
})
