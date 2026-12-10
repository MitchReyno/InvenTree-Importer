import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validate, type MatchLotDto, type MatchQuestionDto } from '@invimport/contracts'
import {
  matchOwningStage,
  matchSettled,
  matchWork,
  type MatchWorkJob,
} from '#/processing/match/work.ts'

const lotA = '00000000-0000-4000-8000-0000000000a1'
const lotB = '00000000-0000-4000-8000-0000000000a2'
const lotC = '00000000-0000-4000-8000-0000000000a3'
const lotD = '00000000-0000-4000-8000-0000000000a4'

type Lot = Pick<MatchLotDto, 'lot_id' | 'state' | 'waits'>
type Question = Pick<MatchQuestionDto, 'lot_id' | 'state'>

function research(lotId: string, state: string): MatchWorkJob {
  return { subject_id: lotId, stage: 'research', state }
}

const zero = { questions: 0, searching: 0, unavailable: 0, unsettled: 0 }

test('a lot’s Match belongs to Examine until its Research has run, then to Research', () => {
  const lot: Lot = { lot_id: lotA, state: 'searching', waits: ['research', 'images'] }
  assert.equal(matchOwningStage(lot, []), 'examine')
  // Research queued, waiting for a slot or not yet claimed hasn't run.
  for (const state of ['queued', 'waiting_for_capacity', 'unclaimed']) {
    assert.equal(matchOwningStage(lot, [research(lotA, state)]), 'examine', state)
  }
  for (const state of ['running', 'ready', 'waiting_for_user', 'failed']) {
    assert.equal(matchOwningStage(lot, [research(lotA, state)]), 'research', state)
  }
  // Another lot's Research, or this lot's Images, says nothing about this lot.
  assert.equal(matchOwningStage(lot, [research(lotB, 'ready')]), 'examine')
  assert.equal(
    matchOwningStage(lot, [{ subject_id: lotA, stage: 'images', state: 'ready' }]),
    'examine',
  )
  // Identify mode is Research's own work.
  assert.equal(matchOwningStage({ ...lot, state: 'identifying' }, []), 'research')
})

test('a Match has settled only with a clear verdict or a decision', () => {
  assert.equal(matchSettled('clear'), true)
  assert.equal(matchSettled('decided'), true)
  for (const state of ['searching', 'unavailable', 'question', 'held', 'identifying'] as const) {
    assert.equal(matchSettled(state), false, state)
  }
  assert.equal(matchSettled(undefined), false)
})

test('Match work counts each live lot under its owning stage', () => {
  const lots: Lot[] = [
    { lot_id: lotA, state: 'question', waits: ['research', 'images'] },
    { lot_id: lotB, state: 'searching', waits: ['research', 'images'] },
    { lot_id: lotC, state: 'unavailable', waits: ['images'] },
  ]
  const questions: Question[] = [
    { lot_id: lotA, state: 'open' },
    { lot_id: lotA, state: 'superseded' },
    { lot_id: lotB, state: 'answered' },
  ]
  // lotC's Research has run, so its search is Research's; lotD has no Match row yet.
  const jobs = [research(lotC, 'ready')]
  const work = matchWork({
    lots,
    questions,
    jobs,
    liveLotIds: new Set([lotA, lotB, lotC, lotD]),
  })
  validate('MatchWork', work)
  assert.deepEqual(work, {
    examine: { questions: 1, searching: 1, unavailable: 0, unsettled: 3 },
    research: { questions: 0, searching: 0, unavailable: 1, unsettled: 1 },
    held_lots: 3,
  })
})

test('settled lots, retired lots and stages nothing waits on count nowhere', () => {
  const lots: Lot[] = [
    { lot_id: lotA, state: 'clear', waits: [] },
    { lot_id: lotB, state: 'decided', waits: [] },
    // Retired by Review: not a live lot, and its open question no longer asks anything.
    { lot_id: lotC, state: 'question', waits: ['research', 'images'] },
  ]
  const work = matchWork({
    lots,
    questions: [{ lot_id: lotC, state: 'open' }],
    jobs: [],
    liveLotIds: new Set([lotA, lotB]),
  })
  assert.deepEqual(work, { examine: zero, research: zero, held_lots: 0 })
})

test('a held lot after Something else is unsettled and holds its stages', () => {
  const work = matchWork({
    lots: [{ lot_id: lotA, state: 'held', waits: ['research', 'images'] }],
    questions: [{ lot_id: lotA, state: 'answered' }],
    jobs: [],
    liveLotIds: new Set([lotA]),
  })
  assert.deepEqual(work, {
    examine: { ...zero, unsettled: 1 },
    research: zero,
    held_lots: 1,
  })
})
