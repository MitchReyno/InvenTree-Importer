import { assert, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { validate, type CaptureSnapshotDto } from './index.ts'

const snapshot = JSON.parse(
  readFileSync(new URL('../tests/fixtures/capture-snapshot.json', import.meta.url), 'utf8'),
) as CaptureSnapshotDto
const lotId = snapshot.lots[0].id

test('a lot is excluded with a reason and included again', () => {
  const edit = (change: unknown) => ({ expected_revision: '1', change })
  validate('CaptureEdit', edit({ kind: 'lot_exclusion', lot_id: lotId, reason: 'Damaged leads' }))
  validate('CaptureEdit', edit({ kind: 'lot_exclusion', lot_id: lotId, reason: null }))
  for (const change of [
    { kind: 'lot_exclusion', lot_id: lotId },
    { kind: 'lot_exclusion', lot_id: lotId, reason: '' },
    { kind: 'lot_exclusion', lot_id: lotId, reason: 'x'.repeat(501) },
    { kind: 'lot_exclusion', lot_id: lotId, reason: 'Two\nlines' },
    { kind: 'lot_exclusion', lot_id: 'not-an-id', reason: 'Damaged' },
  ]) {
    assert.throws(
      () => validate('CaptureEdit', edit(change)),
      undefined,
      undefined,
      JSON.stringify(change),
    )
  }
})

test('an excluded lot carries its reason, and one never excluded may leave it out', () => {
  validate('CaptureSnapshot', snapshot)
  const excluded = {
    ...snapshot,
    lots: [
      {
        ...snapshot.lots[0],
        excluded: { reason: 'Damaged leads', at: '2026-11-08T05:00:00.000Z' },
      },
    ],
  }
  validate('CaptureSnapshot', excluded)
  assert.throws(() =>
    validate('CaptureSnapshot', {
      ...snapshot,
      lots: [{ ...snapshot.lots[0], excluded: { reason: '', at: '2026-11-08T05:00:00.000Z' } }],
    }),
  )
})
