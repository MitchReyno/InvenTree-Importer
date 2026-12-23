import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import type { BriefEntryDto } from '@invimport/contracts'
import { estimateEvidenceMoved } from './estimate-evidence.ts'

useSystemClock()

const LOT = 'lot'
const OTHER_LOT = 'other-lot'

const photo = (n: number) => ({
  kind: 'evidence',
  evidence_id: `photo-${n}`,
  version_id: `version-${n}`,
})

const reading = (n: number, revision = '1', more: object = {}) => ({
  kind: 'observation',
  observation: { id: `reading-${n}`, evidence_version_id: `version-${n}`, revision, ...more },
})

const note = (about: object, text = 'five') => ({
  kind: 'note',
  note_id: `note-${JSON.stringify(about)}`,
  subject_id: null,
  evidence_id: null,
  group_id: null,
  text_sha256: text,
  ...about,
})

const lot = (readings: number[], more: object = {}) => ({
  kind: 'lot',
  lot_id: LOT,
  part_subject_id: 'part',
  observation_ids: readings.map((n) => `reading-${n}`),
  ...more,
})

const entries = (...listed: object[]) => listed as BriefEntryDto[]

/** Photos 1 and 2 are the lot's; photo 3 is another lot's. */
const batch = (...more: object[]) =>
  entries(photo(1), photo(2), photo(3), reading(1), reading(2), reading(3), lot([1, 2]), ...more)

describe('estimateEvidenceMoved', () => {
  test('evidence listed in another order has not moved', () => {
    const read = batch(note({ evidence_id: 'photo-1' }), note({ evidence_id: 'photo-2' }))
    assert.strictEqual(estimateEvidenceMoved(read, [...read].reverse(), LOT), false)
  })

  test('a member gone, corrected or marked as the same item has moved', () => {
    const read = batch()
    const others = [photo(1), photo(2), photo(3), reading(1), reading(3)]
    for (const now of [
      entries(...others, lot([1])),
      entries(...others, reading(2, '2'), lot([1, 2])),
      entries(...others, reading(2, '1', { same_item_as: 'reading-1' }), lot([1, 2])),
    ]) {
      assert.strictEqual(estimateEvidenceMoved(read, now, LOT), true)
    }
  })

  for (const [what, about] of [
    ['the lot’s photo', { evidence_id: 'photo-2' }],
    ['a photo neither side lists', { evidence_id: 'photo-9' }],
    ['a photo group', { group_id: 'group' }],
    ['the batch', {}],
    ['the lot', { subject_id: LOT }],
    ['the lot’s Part', { subject_id: 'part' }],
  ] as const) {
    test(`a note on ${what} corrected, added or cleared has moved`, () => {
      const [without, before, after] = [batch(), batch(note(about)), batch(note(about, 'ten'))]
      assert.strictEqual(estimateEvidenceMoved(before, after, LOT), true)
      assert.strictEqual(estimateEvidenceMoved(without, after, LOT), true)
      assert.strictEqual(estimateEvidenceMoved(before, without, LOT), true)
    })
  }

  test('a batch setting note or an instruction corrected, added or cleared has moved', () => {
    for (const [before, after] of [
      [
        { kind: 'setting_note', scope: 'batch', version: '1' },
        { kind: 'setting_note', scope: 'batch', version: '2' },
      ],
      [
        { kind: 'instruction', instruction_id: 'first', group_id: null },
        { kind: 'instruction', instruction_id: 'second', group_id: null },
      ],
    ]) {
      assert.strictEqual(estimateEvidenceMoved(batch(before), batch(before), LOT), false)
      assert.strictEqual(estimateEvidenceMoved(batch(before), batch(after), LOT), true)
      assert.strictEqual(estimateEvidenceMoved(batch(), batch(after), LOT), true)
      assert.strictEqual(estimateEvidenceMoved(batch(before), batch(), LOT), true)
    }
  })

  for (const [what, about] of [
    ['another lot’s photo', { evidence_id: 'photo-3' }],
    ['another lot', { subject_id: OTHER_LOT }],
  ] as const) {
    test(`a note on ${what} changes nothing for this lot`, () => {
      const [before, after] = [batch(note(about)), batch(note(about, 'ten'))]
      assert.strictEqual(estimateEvidenceMoved(before, after, LOT), false)
    })
  }

  test('a photo listed since the read does not make its note this lot’s', () => {
    const read = batch(note({ evidence_id: 'photo-4' }))
    const now = batch(photo(4), note({ evidence_id: 'photo-4' }, 'ten'))
    assert.strictEqual(estimateEvidenceMoved(read, now, LOT), false)
  })

  test('a lot the session has not read has moved', () => {
    assert.strictEqual(estimateEvidenceMoved(entries(photo(1)), batch(), LOT), true)
  })
})
