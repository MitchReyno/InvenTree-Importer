import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { INBOX_STREAM, OUTBOX_STREAM, type StoredHistoryRow } from '#/agents/model.ts'
import {
  decodeHistoryCursor,
  encodeHistoryCursor,
  pageEnd,
  runsOn,
  sealedWeb,
  storedHistoryRow,
} from './history.service.ts'

describe('session history', () => {
  const ATTEMPT = testId('a', 1)
  const position = {
    at: '2026-11-06T09:00:00.000Z',
    stream: OUTBOX_STREAM,
    attemptId: ATTEMPT,
    seq: '4',
  } as const

  const encoded = (value: unknown) =>
    Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')

  describe('its page cursor', () => {
    test('comes back as the position it was made from', () => {
      const largest = { ...position, stream: INBOX_STREAM, seq: '9223372036854775807' } as const
      for (const given of [position, largest]) {
        assert.deepEqual(decodeHistoryCursor(encodeHistoryCursor(given)), given)
      }
    })

    test('is refused unless each part is one the history could have issued', () => {
      const { at, stream, attemptId, seq } = position
      const invalid = [
        'not json',
        {},
        [at, stream, attemptId],
        [at, stream, attemptId, seq, seq],
        ['2026-02-30T09:00:00.000Z', stream, attemptId, seq],
        ['0000-11-06T09:00:00.000Z', stream, attemptId, seq],
        ['2026-11-06T09:00:00Z', stream, attemptId, seq],
        [at, 2, attemptId, seq],
        [at, stream, 'attempt', seq],
        [at, stream, attemptId, '0'],
        [at, stream, attemptId, 4],
        [at, stream, attemptId, '9223372036854775808'],
      ]
      for (const value of invalid) {
        assert.throws(
          () => decodeHistoryCursor(encoded(value)),
          'invalid_history_cursor',
          JSON.stringify(value),
        )
      }
    })
  })

  test('an attempt ran on the agent VM, the host, or as a fixture', () => {
    assert.strictEqual(runsOn('shared-vm-agent/4'), 'agent_vm')
    assert.strictEqual(runsOn('native-agent/3'), 'host')
    assert.strictEqual(runsOn('synthetic-session/1'), 'fixture')
  })

  test('web access is shown only for a profile that has it', () => {
    const web = { public_pages: true, prefer_datasheets: false }
    assert.strictEqual(sealedWeb('shared-vm-agent/4', { web }), web)
    assert.isNull(sealedWeb('synthetic-session/1', { web }))
  })

  describe('a stored row', () => {
    const JOB = testId('3', 1)
    const row: StoredHistoryRow = {
      stream: OUTBOX_STREAM,
      attempt_id: ATTEMPT,
      attempt_number: '2',
      seq: '4',
      kind: 'status',
      payload: { text: 'Reading the label' },
      created_at: new Date(position.at),
      item_id: null,
      actor_id: null,
      idempotency_key: null,
    }
    const message: StoredHistoryRow = {
      ...row,
      stream: INBOX_STREAM,
      attempt_id: null,
      attempt_number: null,
      kind: 'chat',
      payload: { text: 'Count them again.' },
      item_id: testId('6', 1),
      actor_id: testId('1', 1),
      idempotency_key: 'chat:1',
    }

    test('of a session keeps the attempt it came from', () => {
      const stored = storedHistoryRow(row, JOB)
      assert.deepInclude(stored, { stream: 'outbox', jobId: JOB, attemptNumber: 2 })
      assert.deepInclude(stored.item, { session_id: ATTEMPT, seq: '4', created_at: position.at })
    })

    test('of the operator’s is read against its own lot’s lineage', () => {
      const other = testId('3', 2)
      const stored = storedHistoryRow({ ...message, lineage_id: other }, JOB)
      assert.deepInclude(stored, { stream: 'inbox', jobId: other, idempotencyKey: 'chat:1' })
      assert.strictEqual(storedHistoryRow({ ...message, lineage_id: null }, JOB).jobId, JOB)
      assert.strictEqual(storedHistoryRow(message, JOB).jobId, JOB)
    })

    test('at the foot of a page is where the page ends, and a page of 200 is full', () => {
      const stored = storedHistoryRow(row, JOB)
      const end = encodeHistoryCursor(position)
      const newer = storedHistoryRow({ ...row, seq: '5' }, JOB)
      assert.deepEqual(pageEnd([newer, stored], undefined), {
        bottom_cursor: end,
        page_full: false,
      })
      const full = [...Array.from({ length: 199 }, () => newer), stored]
      assert.deepEqual(pageEnd(full, 'asked'), { bottom_cursor: end, page_full: true })
      // An empty page ends where it was asked from, which a session with nothing yet lacks.
      assert.deepEqual(pageEnd([], 'asked'), { bottom_cursor: 'asked', page_full: false })
      assert.deepEqual(pageEnd([], undefined), { page_full: false })
    })

    test('that breaks its stream’s contract is never shown', () => {
      for (const broken of [
        { ...row, payload: { text: '' } },
        { ...message, kind: 'status' },
      ]) {
        assert.throws(() => storedHistoryRow(broken, JOB))
      }
    })
  })
})
