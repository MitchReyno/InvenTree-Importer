import { assert, describe, test } from 'vitest'
import type { ExistingTarget } from './records-proposed.ts'
import { withRounds, type LotPartRounds } from './records-rounds.ts'
import type { BatchRecordDto } from './records.ts'

type Fill = NonNullable<BatchRecordDto['fills']>[number]

const [A, B] = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']
const target = (lot_id: string, decision: 'add_stock' | 'fill_gaps' = 'fill_gaps') =>
  ({ lot: { lot_id }, decision, target: { part_pk: '144', name: 'R1' } }) as ExistingTarget
const shared = { state: 'ready', detail: 'One approval sets it.' } as const
const image: Fill = { ...shared, kind: 'part_image', label: 'Part image' }
const datasheet: Fill = { ...shared, kind: 'datasheet', label: 'Datasheet' }
const power: Fill = {
  ...shared,
  kind: 'parameter',
  label: 'Power',
  lot_id: A,
  part_pk: '144',
  template_pk: '213',
}
const did = (round_number: string, outcome: 'made' | 'not_made') => ({
  round_number,
  run_id: null,
  outcome,
})
const claimed = (round_number: string) => ({ ...did(round_number, 'made'), live: true })

function rounds(
  lot_id: string,
  round: string,
  live: string | null,
  kinds: Fill['kind'][],
): LotPartRounds {
  return {
    lot_id,
    approved: live !== null,
    claimed_by: live ? claimed(live) : null,
    steps: kinds.map((kind) => ({
      kind,
      part_pk: '144',
      ...(kind === 'parameter' ? { template_pk: '213' } : {}),
      round: did(round, 'not_made'),
    })),
  }
}

describe('records-rounds', () => {
  test('a lot’s own fill reads only that lot’s rounds, for its own field', () => {
    const targets = [target(A), target(B)]
    const planned = [
      rounds(A, '2', null, ['parameter', 'part_image']),
      rounds(B, '3', '3', ['parameter']),
    ]
    const [fill, other] = withRounds([power, { ...power, template_pk: '214' }], targets, planned)
    assert.deepEqual(fill!.last_planned, did('2', 'not_made'))
    assert.notProperty(fill, 'claimed_by')
    assert.notProperty(other, 'last_planned')
  })

  test('an image is the Part’s, so any lot’s last round counts, by number', () => {
    const planned = [rounds(A, '10', '10', ['part_image']), rounds(B, '9', null, ['part_image'])]
    const [fill] = withRounds([image], [target(A), target(B)], planned)
    assert.deepEqual(fill!.last_planned, did('10', 'not_made'))
    // The second lot can still bring it.
    assert.notProperty(fill, 'claimed_by')
    const both = [planned[0]!, rounds(B, '9', '9', [])]
    assert.deepEqual(
      withRounds([image], [target(A), target(B)], both)[0]!.claimed_by,
      claimed('10'),
    )
  })

  test('a lot its round may still give back speaks for the Part before one added later', () => {
    const waiting = { ...claimed('2'), outcome: 'waiting' as const }
    const lots = [rounds(A, '3', '3', []), { ...rounds(B, '2', '2', []), claimed_by: waiting }]
    const [fill] = withRounds([image], [target(A), target(B)], lots)
    assert.deepEqual(fill!.claimed_by, waiting)
  })

  test('a lot that only adds stock can’t bring the datasheet', () => {
    const targets = [target(A), target(B, 'add_stock')]
    const [sheet, picture] = withRounds([datasheet, image], targets, [
      rounds(A, '1', '1', ['datasheet']),
    ])
    assert.deepEqual(sheet!.claimed_by, claimed('1'))
    assert.notProperty(picture, 'claimed_by')
  })

  test('another Part’s step, and a batch with no rounds, add nothing', () => {
    const moved = rounds(A, '1', null, ['parameter'])
    const steps = moved.steps.map((step) => ({ ...step, part_pk: '145' }))
    assert.deepEqual(withRounds([power], [target(A)], [{ ...moved, steps }]), [power])
    assert.deepEqual(withRounds([power], [target(A)], []), [power])
  })
})
