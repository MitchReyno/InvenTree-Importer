import { assert, test } from 'vitest'
import {
  lotItemCount,
  possibleDuplicates,
  sameShownRegion,
  shownRegion,
  validate,
  type CaptureEvidenceObservationDto,
} from './index.ts'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const lot = id(90)
const observation = (n: number, visible_count: number | null, extra = {}) =>
  ({
    id: id(n),
    evidence_version_id: id(50),
    page: 1,
    region: {
      kind: 'pixels',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      source_width: 100,
      source_height: 100,
    },
    readings: { markings: ['1N4148'] },
    visible_count,
    status: 'active',
    supersedes_observation_id: null,
    origin: 'agent',
    agent_session_id: id(70),
    operator_edited: false,
    revision: '1',
    lot_id: lot,
    suggested_lot_ids: [],
    ...extra,
  }) as CaptureEvidenceObservationDto

test('a move or a mark says what the region was shown with', () => {
  const edit = (change: unknown) => ({ expected_revision: '1', change })
  const shown = { lot_id: lot, group: [id(2)] }
  const same_as_shown = { lot_id: lot, group: [id(1), id(3)] }
  const mark = { kind: 'observation_same_item', observation_id: id(2), same_as: id(1) }
  const move = { kind: 'observation_move', observation_id: id(2), lot_id: null }
  const accept = {
    kind: 'observation_suggestion',
    observation_id: id(2),
    lot_id: lot,
    decision: 'accept',
  }
  for (const change of [
    { ...mark, shown, same_as_shown },
    { ...mark, same_as: null, shown, same_as_shown: null },
    { ...move, shown: { ...shown, lot_id: null } },
    { ...accept, shown },
    // A suggested revision is no move, and neither is turning one down.
    { ...accept, lot_id: undefined },
    { ...accept, decision: 'dismiss' },
    { ...accept, lot_id: undefined, decision: 'dismiss' },
  ]) {
    validate('CaptureEdit', edit(JSON.parse(JSON.stringify(change))))
  }
  for (const change of [
    mark,
    { ...mark, shown },
    { ...mark, same_as: undefined, shown, same_as_shown },
    { ...mark, observation_id: 'x', shown, same_as_shown },
    move,
    { ...move, shown: { ...shown, group: [] } },
    { ...move, shown: { ...shown, group: [id(2), id(2)] } },
    accept,
  ]) {
    assert.throws(
      () => validate('CaptureEdit', edit(JSON.parse(JSON.stringify(change)))),
      undefined,
      undefined,
      JSON.stringify(change),
    )
  }
})

test('what a region is shown with is its lot and every active region of its item', () => {
  const regions = [
    observation(1, 1),
    observation(3, 1, { same_item_as: id(1) }),
    observation(2, 1, { same_item_as: id(1) }),
    observation(4, 1, { lot_id: null }),
    observation(5, 1, { status: 'superseded', same_item_as: id(1) }),
  ]
  const group = [id(1), id(2), id(3)]
  for (const member of group) {
    assert.deepEqual(shownRegion(regions, member), { lot_id: lot, group })
  }
  assert.deepEqual(shownRegion(regions, id(4)), { lot_id: null, group: [id(4)] })
  assert.isNull(shownRegion(regions, id(5)))
  assert.isNull(shownRegion(regions, id(6)))
})

test('a region is as it was shown only in the same lot with the same regions', () => {
  const was = { lot_id: lot, group: [id(1), id(2)] }
  assert.isTrue(sameShownRegion(was, { lot_id: lot, group: [id(2), id(1)] }))
  assert.isFalse(sameShownRegion(was, { ...was, lot_id: null }))
  assert.isFalse(sameShownRegion(was, { ...was, group: [id(1)] }))
  assert.isFalse(sameShownRegion(was, { ...was, group: [id(1), id(3)] }))
  assert.isFalse(sameShownRegion(was, { ...was, group: [id(1), id(2), id(3)] }))
})

test('an observation may name the item it shows again, and older observations without it stay valid', () => {
  validate('CaptureEvidenceObservation', observation(1, 200))
  validate('CaptureEvidenceObservation', observation(2, 200, { same_item_as: id(1) }))
  assert.throws(() =>
    validate('CaptureEvidenceObservation', observation(2, 200, { same_item_as: 'x' })),
  )
})

test('a lot counts each physical item once, and stays uncounted when no observation counts', () => {
  const bag = observation(1, 200)
  const again = observation(2, 200, { same_item_as: id(1) })
  const other = observation(3, 50)
  const elsewhere = { ...observation(4, 999), lot_id: id(91) }
  assert.strictEqual(lotItemCount([bag, other, elsewhere], lot), 250)
  assert.strictEqual(lotItemCount([bag, { ...again, same_item_as: undefined }, other], lot), 450)
  assert.strictEqual(lotItemCount([bag, again, other, elsewhere], lot), 250)
  // A marked group counts its largest count once, whichever row carries it.
  assert.strictEqual(
    lotItemCount([observation(1, null), observation(2, 30, { same_item_as: id(1) })], lot),
    30,
  )
  assert.strictEqual(lotItemCount([observation(1, null)], lot), null)
  assert.strictEqual(lotItemCount([{ ...bag, status: 'suggested' }], lot), null)
})

test('observations of one lot with the same markings are possible duplicates until marked as one item', () => {
  const marked = (n: number, markings: string[], extra = {}) =>
    observation(n, 200, { readings: { markings }, ...extra })
  assert.strictEqual(possibleDuplicates([marked(1, ['1N4148']), marked(2, [' 1n4148 '])]), 1)
  assert.strictEqual(
    possibleDuplicates([marked(1, ['1N4148']), marked(2, ['1N4148'], { same_item_as: id(1) })]),
    0,
  )
  // Different lots, different markings, no markings or a suggestion are not duplicates.
  assert.strictEqual(
    possibleDuplicates([
      marked(1, ['1N4148']),
      { ...marked(2, ['1N4148']), lot_id: id(91) },
      marked(3, ['BC547']),
      marked(4, []),
      marked(5, []),
      { ...marked(6, ['BC547']), status: 'suggested' },
    ]),
    0,
  )
  assert.strictEqual(
    possibleDuplicates([marked(1, ['A', 'B']), marked(2, ['B', 'A']), marked(3, ['a', 'b'])]),
    2,
  )
})

test('the batch list counts possible duplicates, and may carry step and evidence counts', () => {
  const step = { jobs: 2, ready: 1, running: 1 }
  const workflow = {
    lots: 5,
    ready: 0,
    needs_review: 5,
    blocked: 0,
    approved: 0,
    open_questions: 0,
    active_jobs: 1,
    latest_round: null,
    thumbnail: null,
    possible_duplicates: 0,
  }
  const list = (extra: object) => ({
    batches: [
      {
        id: id(1),
        source_id: id(2),
        title: 'Jaycar receipt',
        revision: '1',
        archived: false,
        updated_at: '2026-11-08T09:00:00.000Z',
        workflow: { ...workflow, ...extra },
      },
    ],
    truncated: false,
  })
  validate('InboxList', list({}))
  validate(
    'InboxList',
    list({
      steps: { examine: step, research: step, images: step },
      evidence: { photos: 4, documents: 1, other: 0 },
      possible_duplicates: 1,
    }),
  )
  assert.throws(() => validate('InboxList', list({ possible_duplicates: -1 })))
  assert.throws(() => validate('InboxList', list({ evidence: { photos: 4 } })))
})

test('an operator’s reading carries no level; an agent’s must', () => {
  const change = (readings: object) => ({
    expected_revision: '1',
    change: {
      kind: 'observation',
      observation_id: id(1),
      evidence_version_id: id(50),
      region: observation(1, null).region,
      readings,
    },
  })
  validate('CaptureEdit', change({ markings: ['1N4148'], source_kind: 'label' }))
  assert.throws(() => validate('CaptureEdit', change({ markings: ['1N4148'], confidence: 'high' })))
  assert.throws(() => validate('AgentEvidenceReadings', { markings: ['1N4148'] }))
})
