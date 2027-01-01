import { captureLot, captureSnapshot, TEST_IDS, testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { ProcessingError } from '#/processing/model.ts'
import { openLotFlags, resolveLotFlag } from './lot-flags.service.ts'

describe('the operator’s flags', () => {
  const snapshot = captureSnapshot({
    revision: '2',
    lots: [captureLot(), captureLot({ id: testId('9', 9), retired: true })],
  })
  const flag = {
    id: testId('8', 1),
    lot_id: TEST_IDS.lot,
    job_id: testId('8', 2),
    kind: 'problem',
    fields: ['quantity'],
    text: 'The count is too high.',
    state: 'open',
  }

  async function resolving(stored: object | null, reason?: string) {
    const fake = fakePool([
      {
        match: /^SELECT[^]*processing_lot_flag/,
        reply: () => (stored ? [{ ...flag, ...stored }] : []),
      },
      { match: 'UPDATE public.processing_lot_flag', reply: () => [] },
      { match: 'update "ui_stream"', reply: () => [['7']] },
      { match: /ui_event/, reply: () => [] },
    ])
    const outcome = await resolveLotFlag(
      await fake.pool.connect(),
      { snapshot, streamId: testId('8', 3) },
      testId('8', 4),
      flag.id,
      reason === undefined ? {} : { reason },
    ).catch((error: unknown) => {
      assert.instanceOf(error, ProcessingError)
      return [error.code, error.statusCode]
    })
    const written = fake.queries.filter(({ text }) => text.startsWith('UPDATE'))
    return { outcome, values: written.map((query) => query.values), unknown: fake.unknown }
  }

  for (const { name, stored, reason, refused } of [
    { name: 'an unknown flag', stored: null, reason: 'x', refused: ['flag_not_found', 404] },
    {
      name: 'a retired lot’s flag',
      stored: { lot_id: testId('9', 9) },
      reason: 'x',
      refused: ['lot_retired', 409],
    },
    {
      name: 'a withdrawn flag',
      stored: { state: 'withdrawn' },
      reason: 'x',
      refused: ['flag_closed', 409],
    },
    { name: 'a problem with no reason', stored: {}, refused: ['reason_required', 422] },
    {
      name: 'a reason that can’t be stored',
      stored: {},
      reason: 'a\u0000b',
      refused: ['invalid_reason', 422],
    },
  ]) {
    test(`${name} is refused and nothing is written`, async () => {
      const { outcome, values } = await resolving(stored, reason)
      assert.deepEqual(outcome, refused)
      assert.isEmpty(values)
    })
  }

  test('a problem closes with its reason, and a suggestion with or without one', async () => {
    const operator = testId('8', 4)
    for (const [stored, reason, kept] of [
      [{}, 'Two reels.', 'Two reels.'],
      [{ kind: 'suggestion' }, 'No.', 'No.'],
      [{ kind: 'suggestion' }, undefined, null],
    ] as const) {
      const { outcome, values, unknown } = await resolving(stored, reason)
      assert.deepEqual(unknown, [])
      assert.deepEqual(outcome, { flag_id: flag.id, state: 'resolved' })
      assert.deepEqual(values, [[flag.id, 'resolved', operator, kept]])
    }
  })

  test('the read leaves out a retired lot’s flags and the lineage', async () => {
    const raised_at = new Date('2026-12-24T01:02:03.004Z')
    const { state: _state, ...shown } = { ...flag, raised_at, stage: 'research' }
    const { pool } = fakePool([
      { match: 'processing_lot_flag', reply: () => [shown, { ...shown, lot_id: testId('9', 9) }] },
    ])
    const { job_id: _lineage, ...expected } = shown
    assert.deepEqual(await openLotFlags(await pool.connect(), snapshot), {
      batch_id: snapshot.id,
      flags: [{ ...expected, raised_at: '2026-12-24T01:02:03.004Z' }],
    } as never)
  })
})
