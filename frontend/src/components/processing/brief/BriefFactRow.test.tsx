import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { BriefEntryDto } from '@invimport/contracts'
import { briefLot, briefNote, viewOf } from '#/test/brief'
import { render } from '#/test/render'
import { at, H } from '#/test/session-history'
import { BriefFactRow } from './BriefFactRow'

const PART = 'd0000000-0000-4000-8000-00000000000d'
const GROUP = 'd1000000-0000-4000-8000-00000000000d'
const UNKNOWN = 'd2000000-0000-4000-8000-00000000000d'

/** The brief's first fact as a row, with the brief's other entries to name things by. */
function row(fact: BriefEntryDto, lotId: string | null = H.lot, ...others: BriefEntryDto[]) {
  const view = viewOf(fact, ...others)
  const { container } = render(<BriefFactRow fact={view.facts[0]} view={view} lotId={lotId} />)

  return { text: screen.getByRole('listitem').textContent, time: container.querySelector('time') }
}

test.each([
  ['the batch', briefNote()],
  ['this lot', briefNote({ subject_id: H.lot })],
  ['Packet B', briefNote({ subject_id: H.otherLot })],
  ['Zener 5V1', briefNote({ subject_id: PART })],
  ['its Part', briefNote({ subject_id: UNKNOWN })],
  ['a group of photos', briefNote({ group_id: GROUP })],
  ['Bench bag', briefNote({ evidence_id: H.evidence })],
  ['a photo', briefNote({ evidence_id: H.evidence2 })],
])('a note says it is about %s', (about, note) => {
  const { text } = row(
    note,
    H.lot,
    briefLot({ lot_id: H.otherLot, label: 'Packet B' }),
    { kind: 'part', part_subject_id: PART, label: 'Zener 5V1', revision: '1' },
    {
      kind: 'evidence',
      evidence_id: H.evidence,
      version_id: H.version,
      sha256: 'c'.repeat(64),
      media_type: 'image/jpeg',
      label: 'Bench bag',
      regions: [],
    },
  )
  expect(text).toBe(`Note Bought in 2019about ${about}`)
})

test('an answer shows each step with the value given, and when', () => {
  const { text, time } = row({
    kind: 'answer',
    source: 'human',
    question_id: H.question,
    answer_id: H.answer,
    subject_id: H.lot,
    actor_id: H.actor,
    answered_at: at(2),
    steps: [
      { step_id: 'variant', prompt: 'Which variant?', value: 'ATmega328P-AU' },
      { step_id: 'count', prompt: 'How many?', value: '10' },
    ],
  })
  expect(text).toContain('Answer Which variant? → ATmega328P-AU · How many? → 10')
  expect(time).toHaveAttribute('datetime', at(2))
})

test.each([
  ['batch', 'Batch note'],
  ['order', 'Order note'],
] as const)('a saved %s note is named for what it is about', (scope, name) => {
  const { text, time } = row({
    kind: 'setting_note',
    source: 'human',
    scope,
    version: '2',
    text: 'From the attic',
    text_sha256: 'b'.repeat(64),
    actor_id: H.actor,
    created_at: at(4),
  })
  expect(text).toContain(`${name} From the attic`)
  expect(time).toHaveAttribute('datetime', at(4))
})

test.each([
  [null, ''],
  [{ reason: 'Sold', at: at(5) }, ' · left out of the batch'],
])('a lot edit says the quantity left, and whether the lot was left out', (excluded, end) => {
  const { text } = row({
    kind: 'lot_edit',
    source: 'human',
    edit_id: `lot:${H.lot}:${'d'.repeat(64)}`,
    lot_id: H.lot,
    lot_revision: '4',
    label: 'Packet A',
    quantity: { mode: 'set', value: '480' },
    part_subject_id: null,
    excluded,
  })
  expect(text).toBe(`Lot edit Packet A · quantity 480${end}`)
})
