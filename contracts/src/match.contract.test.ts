import { assert, describe, test } from 'vitest'
import { conforms } from './index.ts'
import type { MatchLotDto, MatchQuestionDto } from './match.ts'
import { TEST_IDS, testId } from './testing/ids.ts'

const { batch, lot } = TEST_IDS
const AT = '2026-11-24T00:00:00.000Z'
const KEY = { kind: 'mpn', mpn: 'LM358N', manufacturer: 'Texas Instruments' } as const
const PART = {
  kind: 'part',
  part: { pk: '144', name: 'LM358N', has_image: false },
  verdict: 'exact',
  matched_by: [{ key: KEY, reason: 'mpn_and_manufacturer' }],
  missing: [{ kind: 'datasheet' }],
  parameters_known: true,
  stock: [{ pk: '9', batch: '2204', quantity: '0' }],
} as const
const LOT: MatchLotDto = {
  lot_id: lot,
  identity: { kind: 'examine', proposal_id: testId('4', 1) },
  state: 'question',
  generation: '2',
  settled_generation: '2',
  keys: [KEY],
  searchable: true,
  verdict: 'exact',
  candidates: [structuredClone(PART) as unknown as MatchLotDto['candidates'][number]],
  waits: ['research', 'images'],
}
const QUESTION: MatchQuestionDto = {
  id: testId('6', 1),
  lot_id: lot,
  revision: '2',
  state: 'open',
  kind: 'candidates',
  title: 'Is this LM358N?',
  reason: 'InvenTree already has this Part.',
  steps: [
    {
      id: 'decision',
      prompt: 'What should happen?',
      assumption: 'Research waits.',
      answer: {
        kind: 'choice',
        other: true,
        options: [
          { id: 'add', label: 'Add stock' },
          { id: 'new', label: 'New Part' },
        ],
      },
    },
  ],
  keys: [KEY],
  candidates: LOT.candidates,
  notes: [],
  asked_at: AT,
}
const many = <T>(count: number, item: T) => Array.from({ length: count }, () => item)

describe('match', () => {
  test('each kind of key carries what it searches by', () => {
    const key = (value: object) => conforms('MatchKey', value)

    assert.isTrue(key(KEY))
    assert.isTrue(key({ kind: 'mpn', mpn: 'LM358N' }))
    assert.isTrue(key({ kind: 'nsn', nsn: '5962-01-234-5678' }))
    assert.isTrue(key({ kind: 'sku', sku: 'H-12', house_number: true }))
    assert.isFalse(key({ kind: 'type', type: 'LM358' }), 'a type alone is not a key')
    assert.isFalse(key({ kind: 'nsn', nsn: '5962012345678' }))
    assert.isFalse(key({ kind: 'mpn', mpn: '' }))
    assert.isFalse(key({ kind: 'mpn', mpn: 'LM\u0000358' }))
    assert.isFalse(key({ kind: 'sku', sku: 'H-12', house_number: false }))
  })

  test('a candidate Part says how it matched; its stock may have run out', () => {
    const candidate = (change: object) => conforms('MatchCandidate', { ...PART, ...change })

    assert.isTrue(candidate({}))
    assert.isTrue(candidate({ stock_locations: [{ pk: '4' }] }))
    assert.isFalse(candidate({ matched_by: [] }))
    assert.isFalse(candidate({ verdict: 'none' }))
    assert.isFalse(candidate({ missing: [{ kind: 'parameter' }] }))
    assert.isFalse(candidate({ stock: many(6, PART.stock[0]) }))
  })

  test('a candidate lot names its batch', () => {
    const other = {
      kind: 'lot',
      batch_id: batch,
      batch_title: 'Drawer 3',
      lot_id: lot,
      lot_label: 'Packet A',
      matched_by: PART.matched_by,
    }

    assert.isTrue(conforms('MatchCandidate', other))
    assert.isFalse(conforms('MatchCandidate', { ...other, batch_id: undefined }))
  })

  test('a lot keeps at most five candidates and forty keys', () => {
    const with_ = (change: object) => conforms('MatchLot', { ...LOT, ...change })

    assert.isTrue(with_({ candidates: many(5, PART), keys: many(40, KEY) }))
    assert.isFalse(with_({ candidates: many(6, PART) }))
    assert.isFalse(with_({ keys: many(41, KEY) }))
    assert.isTrue(with_({ settled_generation: '0', state: 'searching' }))
    assert.isFalse(with_({ generation: '0' }), 'a lot is only listed once searched for')
    assert.isFalse(with_({ waits: ['images', 'images'] }))
  })

  test('an approval of the lot is told in full only to an operator who may read it', () => {
    const lotWith = (contribution: object) => conforms('MatchLot', { ...LOT, contribution })
    const run = { readable: true, run_id: testId('7', 1), batch_id: batch, stock: 'created' }

    assert.isTrue(lotWith(run))
    assert.isTrue(lotWith({ readable: false }))
    assert.isFalse(lotWith({ ...run, readable: false }))
    assert.isFalse(lotWith({ readable: true }))
  })

  test('a batch’s read holds its lots and their questions', () => {
    const read = {
      batch_id: batch,
      capture_revision: '3',
      pipeline: 'match',
      lots: [LOT],
      questions: [QUESTION],
    }

    assert.isTrue(conforms('BatchMatch', read))
    assert.isTrue(
      conforms('MatchQuestion', {
        ...QUESTION,
        state: 'answered',
        answer: { answered_at: AT, decision: 'add_stock', part_pk: '144' },
      }),
    )
    assert.isFalse(conforms('MatchQuestion', { ...QUESTION, steps: [] }))
    assert.isFalse(conforms('BatchMatch', { ...read, pipeline: 'examine' }))
  })

  test('one question takes one step’s answer; a batch answer takes at least two questions', () => {
    const step = { step_id: 'decision', value: { kind: 'choice', option_id: 'add' } }
    const single = (steps: unknown[]) =>
      conforms('MatchAnswer', { expected_question_revision: '2', steps })
    const each = {
      question_id: QUESTION.id,
      expected_question_revision: '2',
      option_id: 'add',
    }

    assert.isTrue(single([step]))
    assert.isFalse(single([]))
    assert.isFalse(single([step, step]))
    assert.isTrue(
      conforms('MatchBatchAnswer', { answers: [each, { ...each, question_id: testId('6', 2) }] }),
    )
    assert.isFalse(conforms('MatchBatchAnswer', { answers: [each] }))
  })

  test('a check names each lot once', () => {
    assert.isTrue(conforms('MatchCheck', { lot_ids: [lot] }))
    assert.isFalse(conforms('MatchCheck', { lot_ids: [] }))
    assert.isFalse(conforms('MatchCheck', { lot_ids: [lot, lot] }))
  })
})
