import { expect, test } from 'vitest'
import type { ManualRunDto } from './manual.ts'
import { RoundNeed } from './round-ref.ts'
import {
  mostPressingNeed,
  needsSomebody,
  neverStarted,
  notMade,
  onlyKept,
  recoverable,
  roundNeed,
  unanswered,
} from './run-outcome.ts'

type Run = Parameters<typeof recoverable>[0]
type Effect = NonNullable<ManualRunDto['supported_effects']>[number]

const stopped = (extra: Partial<Run> = {}): Run => ({
  state: 'settled_incomplete',
  operations: [],
  ...extra,
})
const effect = (extra: Partial<Effect>) =>
  stopped({
    supported_effects: [{ recovery_action: null, verification: null, ...extra } as Effect],
  })

test.each<[string, Run, boolean]>([
  ['a run with nothing to offer', stopped(), false],
  ['a run that needs checking', stopped({ state: 'recovery_required' }), true],
  ['a refused change', effect({ rejected: true }), false],
  ['a change stopped by a conflict', effect({ conflict: 'existing_value_changed' }), false],
  ['a step to resume', effect({ recovery_action: 'resume_effect' }), true],
  ['an optional check', effect({ recovery_action: 'verify_effect' }), false],
  [
    'a check that found the record changed',
    effect({ recovery_action: 'verify_effect', verification: 'missing_or_changed' }),
    true,
  ],
  [
    'a check that couldn’t read the record',
    effect({ recovery_action: 'verify_effect', verification: 'unavailable' }),
    true,
  ],
])('%s: recoverable %s', (_case, run, expected) => {
  expect(recoverable(run)).toBe(expected)
})

const outcome = (extra: Partial<Effect>) =>
  ({ certainty: 'none', recovery_action: null, verification: null, ...extra }) as Effect
const kept = outcome({ conflict: 'record_kept_as_found', remote_pks: ['3001'] })

test('what a run didn’t make is each change that is over, and none that may still be made', () => {
  const over = [
    outcome({ rejected: true }),
    outcome({ conflict: 'existing_value_changed' }),
    outcome({ conflict: 'create_not_made' }),
    outcome({ target_deleted: true }),
    outcome({ not_sent_because: 'not_made' }),
    outcome({ not_sent_because: 'kept_as_found' }),
  ]
  const others = [
    outcome({ certainty: 'confirmed' }),
    outcome({ certainty: 'unknown' }),
    // A link whose item carries another barcode stays unknown while a sent link may still land.
    outcome({ certainty: 'unknown', conflict: 'attribution_conflict' }),
    outcome({ recovery_action: 'resume_effect' }),
    kept,
  ]
  expect(notMade({ supported_effects: [...over, ...others] })).toEqual(over)
  expect(notMade({})).toEqual([])
})

test('a run fell short only in what was kept when nothing else is unmade or left to do', () => {
  const run = (...supported_effects: Effect[]) => stopped({ supported_effects })
  const made = outcome({ certainty: 'confirmed' })
  expect(onlyKept(run(made, kept))).toBe(true)
  expect(onlyKept(run(made))).toBe(false)
  expect(onlyKept(run(kept, outcome({ not_sent_because: 'kept_as_found' })))).toBe(false)
  expect(onlyKept(run(kept, outcome({ recovery_action: 'resume_effect' })))).toBe(false)
  expect(onlyKept({ ...run(kept), state: 'running' })).toBe(false)
})

const LATER = { round_number: '3', run_id: null }
const finished = (
  dispatch_state: ManualRunDto['dispatch_state'],
  ...supported_effects: Effect[]
) => ({
  ...stopped({ supported_effects }),
  dispatch_state,
})

test('a step a later round took up is that round’s to answer for', () => {
  const taken = outcome({ rejected: true, prepared_again: LATER })
  const left = outcome({ rejected: true })
  expect(unanswered({ supported_effects: [taken, left, kept] })).toEqual([left])
  expect(notMade({ supported_effects: [taken, left] })).toEqual([taken, left])
  expect(unanswered({})).toEqual([])
})

test('a step answered by hand stops asking, and hides nothing else', () => {
  const answered_at = '2026-12-01T10:00:00.000Z'
  const said = outcome({ rejected: true, hand_record: { answer: 'done', answered_at } })
  const made = outcome({ certainty: 'confirmed' })
  const needs = (...effects: Effect[]) => roundNeed(finished('finished', ...effects))

  expect(needs(made, said)).toBeNull()
  expect(needs(said, outcome({ rejected: true }))).toBe('not_made')
  expect(needs(said, outcome({ certainty: 'unknown' }))).not.toBeNull()
  expect(needs(said, outcome({ recovery_action: 'resume_effect' }))).toBe('recover')
  // The round still didn't make it.
  expect(notMade({ supported_effects: [said] })).toEqual([said])
  expect(unanswered({ supported_effects: [said] })).toEqual([])
  expect(needs(made, outcome({ rejected: true, hand_answers: ['done'] }))).toBe('not_made')
})

test('a round needs somebody for anything not taken up, unknown or recoverable', () => {
  const taken = outcome({ rejected: true, prepared_again: LATER })
  const made = outcome({ certainty: 'confirmed' })
  const needs = (...effects: Effect[]) => needsSomebody(finished('finished', ...effects))

  expect(needs(made, taken)).toBe(false)
  expect(needs(taken, kept)).toBe(false)
  expect(needs(taken, outcome({ rejected: true }))).toBe(true)
  expect(needs(taken, outcome({ certainty: 'unknown' }))).toBe(true)
  expect(needs(taken, outcome({ recovery_action: 'resume_effect' }))).toBe(true)
  // Not over, though nothing says why.
  expect(needs(taken, outcome({}))).toBe(true)
  expect(needs(made)).toBe(true)
  expect(needs()).toBe(true)
})

test('a complete round asks about what a check missed until another check has answered', () => {
  const missing = { certainty: 'confirmed', verification: 'missing_or_changed' } as const
  const need = (dispatch_state: ManualRunDto['dispatch_state'], ...effects: Effect[]) =>
    roundNeed({ ...finished(dispatch_state, ...effects), state: 'settled_complete' })
  const fine = outcome({ certainty: 'confirmed', verification: 'matches' })

  expect(need('finished', outcome({ ...missing, recovery_action: 'verify_effect' }))).toBe(
    'recover',
  )
  for (const checking of ['queued', 'running'] as const) {
    // The other record is the one being checked, or this one is. Neither has answered.
    expect(need(checking, outcome(missing), fine)).toBe('check')
    expect(need(checking, fine)).toBeNull()
    expect(need(checking, outcome({ ...missing, target_deleted: true }))).toBeNull()
  }
})

test('a round needs nobody once all it fell short in was kept or is settled', () => {
  const settled = outcome({ rejected: true, needs_nobody: true })
  const unsent = outcome({ not_sent_because: 'kept_as_found', needs_nobody: true })
  const made = outcome({ certainty: 'confirmed' })
  const needs = (...effects: Effect[]) => roundNeed(finished('finished', ...effects))

  expect(needs(made, kept)).toBeNull()
  expect(needs(made, settled)).toBeNull()
  expect(needs(kept, unsent)).toBeNull()
  expect(unanswered({ supported_effects: [settled, unsent] })).toEqual([])
  expect(notMade({ supported_effects: [settled] })).toEqual([settled])
  // What a kept record ruled out can still be prepared again.
  expect(needs(kept, outcome({ not_sent_because: 'kept_as_found' }))).toBe('not_made')
  expect(needs(settled, outcome({}))).toBe('not_made')
  expect(needs(settled, outcome({ certainty: 'unknown' }))).toBe('check')
  expect(needs(kept, outcome({ recovery_action: 'resume_effect' }))).toBe('recover')
})

test('what several rounds need most says any doubt first, and hides no need', () => {
  expect(mostPressingNeed(['queue', 'not_made', 'recover', 'check'])).toBe('recover')
  expect(mostPressingNeed(['not_made', 'queue', 'check'])).toBe('check')
  expect(mostPressingNeed(['queue', null, 'not_made'])).toBe('not_made')
  expect(mostPressingNeed([null, null])).toBeNull()
  expect(mostPressingNeed([])).toBeNull()
  for (const { const: need } of RoundNeed.anyOf) {
    expect(mostPressingNeed([null, need, null])).toBe(need)
  }
})

test('an approved round needs somebody until it is queued', () => {
  const approved = (dispatch_state: ManualRunDto['dispatch_state']) => ({
    ...finished(dispatch_state, outcome({ certainty: 'none' })),
    state: 'queued' as const,
  })
  expect(neverStarted(approved('not_requested'))).toBe(true)
  expect(roundNeed(approved('not_requested'))).toBe('queue')
  expect(neverStarted(approved('queued'))).toBe(false)
  expect(needsSomebody(approved('queued'))).toBe(false)
  expect(neverStarted(finished('finished'))).toBe(false)
})

test('a round needs nobody while its dispatch runs, nor once it did all it was for', () => {
  const unknown = outcome({ certainty: 'unknown' })
  expect(needsSomebody({ ...finished('running', unknown), state: 'running' })).toBe(false)
  expect(needsSomebody({ ...finished('interrupted', unknown), state: 'recovery_required' })).toBe(
    true,
  )
  const complete = { ...finished('finished'), state: 'settled_complete' as const }
  expect(needsSomebody(complete)).toBe(false)
})
