import { assert, describe, test } from 'vitest'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { supportedState } from '#test/support/effects-run-plan.ts'
import { handFacts, type HandFacts } from './hand-answers.ts'
import type { HandRecordRow } from './hand-records.repository.ts'

useSystemClock()

const AT = new Date('2026-12-01T10:00:00.000Z')
const ON = { model: 'stockitem', pk: '7101' } as const
const refused = (fields: Partial<SupportedState> = {}) =>
  supportedState({ kind: 'stock_note', rejected: true, ...fields })
const said = (answer: HandRecordRow['answer']): HandRecordRow => ({
  change_key: 'note',
  sequence: '1',
  answer,
  created_at: AT,
})
const never = () => false

type Given = Partial<{
  state: SupportedState
  goesOn: Parameters<typeof handFacts>[0]['goesOn'] | null
  isAwaited: boolean
  way: Parameters<typeof handFacts>[0]['way']
  round: Parameters<typeof handFacts>[1]
  latest: HandRecordRow
  since: (at: Date) => boolean
}>
const facts = (given: Given = {}) => {
  const { state = refused(), goesOn = ON, isAwaited = false, way, latest, since = never } = given
  const step = { state, goesOn: goesOn ?? undefined, way, isAwaited }
  return handFacts(step, given.round ?? 'settled_incomplete', latest, since)
}

const BOTH: HandFacts = { hand_answers: ['done', 'nothing_to_do'] }
const NOTHING_TO_DO: HandFacts = { hand_answers: ['nothing_to_do'] }
const DONE: HandFacts = { hand_record: { answer: 'done', answered_at: AT.toISOString() } }

describe('hand-answers', () => {
  test('what can be said goes by the step and its record', () => {
    assert.deepEqual(facts(), BOTH)
    assert.deepEqual(facts({ round: 'settled_complete' }), BOTH)
    assert.deepEqual(facts({ goesOn: { ...ON, deleted: true } }), NOTHING_TO_DO)
    for (const kind of ['create_order_line', 'issue_order'] as const) {
      assert.deepEqual(facts({ state: refused({ kind }) }), NOTHING_TO_DO, kind)
    }
  })

  test('a step with no known record only needs nothing done, and not while a lot may go in', () => {
    const step = { state: refused({ kind: 'create_manufacturer' }), goesOn: null }
    assert.deepEqual(facts(step), NOTHING_TO_DO)
    assert.deepEqual(facts({ ...step, isAwaited: true }), {})
    assert.deepEqual(facts({ ...step, isAwaited: true, latest: said('nothing_to_do') }), {})
    // One whose record is known can be done there whatever its lots do.
    assert.deepEqual(facts({ isAwaited: true }), BOTH)
  })

  test('nothing can be said before the round is over, or once nobody is needed', () => {
    for (const round of ['queued', 'running', 'stopping', 'recovery_required'] as const) {
      assert.deepEqual(facts({ round }), {}, round)
    }
    assert.deepEqual(facts({ way: { needs_nobody: true } }), {})
  })

  test('a step that may have been made takes no answer, and none counts for it', () => {
    const unsure = [
      supportedState({ kind: 'stock_note', certainty: 'unknown' }),
      supportedState({ kind: 'stock_note', certainty: 'confirmed' }),
      // Sent, and then stopped for what InvenTree had: the lost request may still land.
      supportedState({
        kind: 'stock_tags',
        conflict: 'existing_value_changed',
        createIntentId: '00000000-0000-4000-8000-000000000001',
      }),
    ]
    for (const state of unsure) {
      assert.deepEqual(facts({ state }), {}, JSON.stringify(state))
      assert.deepEqual(facts({ state, latest: said('done') }), {}, JSON.stringify(state))
    }
  })

  test('a step that waited on stock its round never made takes an answer', () => {
    const waiting = supportedState({ kind: 'stock_attachment' })
    assert.deepEqual(facts({ state: waiting, way: {} }), BOTH)
    assert.deepEqual(facts({ state: waiting }), {})
    const sent = { ...waiting, createIntentId: '00000000-0000-4000-8000-000000000001' }
    assert.deepEqual(facts({ state: sent, way: {} }), {})
  })

  test('an order left as it was takes an answer', () => {
    const state = supportedState({ kind: 'complete_order', conflict: 'order_left_as_is' })
    assert.deepEqual(facts({ state, goesOn: { model: 'purchaseorder', pk: '12' } }), BOTH)
  })

  test('the last answer counts until it is taken back or the value is chosen again', () => {
    assert.deepEqual(facts({ latest: said('done') }), DONE)
    assert.deepEqual(facts({ latest: said(null) }), BOTH)
    assert.deepEqual(facts({ latest: said('done'), since: (at) => at === AT }), BOTH)
    // A round going on, or nobody being needed, doesn't undo what was said.
    assert.deepEqual(facts({ latest: said('done'), round: 'running' }), DONE)
    assert.deepEqual(facts({ latest: said('done'), way: { needs_nobody: true } }), DONE)
  })
})
