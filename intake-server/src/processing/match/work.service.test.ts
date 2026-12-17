import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { validate, type MatchLotDto, type MatchQuestionDto } from '@invimport/contracts'
import {
  matchOwningStage,
  matchSettled,
  matchWork,
  type MatchWorkJob,
} from '#/processing/match/work.service.ts'

useSystemClock()

describe('work', () => {
  const lotA = '00000000-0000-4000-8000-0000000000a1'
  const lotB = '00000000-0000-4000-8000-0000000000a2'
  const lotC = '00000000-0000-4000-8000-0000000000a3'
  const lotD = '00000000-0000-4000-8000-0000000000a4'

  type Lot = Pick<MatchLotDto, 'lot_id' | 'state' | 'waits'>
  type Question = Pick<MatchQuestionDto, 'lot_id' | 'state'>

  function job(lotId: string, stage: 'research' | 'images', state: string): MatchWorkJob {
    return { subject_id: lotId, stage, state }
  }

  const zero = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
  const noHold = { choice: 0, other: 0 }

  type Sources = Parameters<typeof matchWork>[0]

  /** Match work where every asking lot's question can be answered now, unless `answerable` says. */
  function count(sources: Omit<Sources, 'answerable'> & { answerable?: Sources['answerable'] }) {
    return matchWork({
      answerable: new Set(
        sources.lots.filter((lot) => lot.state === 'question').map((lot) => lot.lot_id),
      ),
      ...sources,
    })
  }

  const none = new Set<string>()

  test('a lot’s Match belongs to Examine until its Research has run, then to Research', () => {
    const lot: Lot = { lot_id: lotA, state: 'searching', waits: ['research', 'images'] }
    assert.strictEqual(matchOwningStage(lot, none), 'examine')
    // Research has run once the lot was claimed into an attempt, which a requeue keeps.
    assert.strictEqual(matchOwningStage(lot, new Set([lotA])), 'research')
    assert.strictEqual(matchOwningStage(lot, new Set([lotB])), 'examine')
    // Identify mode is Research's own work.
    assert.strictEqual(matchOwningStage({ ...lot, state: 'identifying' }, none), 'research')
  })

  test('a Match has settled only with a clear verdict or a decision', () => {
    assert.strictEqual(matchSettled('clear'), true)
    assert.strictEqual(matchSettled('decided'), true)
    for (const state of ['searching', 'unavailable', 'question', 'held', 'identifying'] as const) {
      assert.strictEqual(matchSettled(state), false, state)
    }
    assert.strictEqual(matchSettled(undefined), false)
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
    // lotC's Research has run and finished, so its failed search is Research's; lotD has no Match
    // row yet.
    const work = count({
      lots,
      questions,
      jobs: [job(lotC, 'research', 'ready')],
      researchOwned: new Set([lotC]),
      liveLotIds: new Set([lotA, lotB, lotC, lotD]),
    })
    validate('MatchWork', work)
    assert.deepEqual(work, {
      examine: { ...zero, questions: 1, searching: 1, unsettled: 3 },
      research: { ...zero, unavailable: 1, unsettled: 1 },
      open_questions: 1,
      // Only lotA waits on a choice; lotC's Research is done, so only its Images is held.
      held: { research: { choice: 1, other: 2 }, images: { choice: 1, other: 3 } },
    })
  })

  test('settled lots whose stages finished count nowhere', () => {
    const lots: Lot[] = [
      { lot_id: lotA, state: 'clear', waits: [] },
      { lot_id: lotB, state: 'decided', waits: [] },
    ]
    const work = count({
      lots,
      questions: [],
      jobs: [],
      researchOwned: none,
      liveLotIds: new Set([lotA, lotB]),
    })
    assert.deepEqual(work, {
      examine: zero,
      research: zero,
      open_questions: 0,
      held: { research: noHold, images: noHold },
    })
  })

  test('a question counts as the Match read lists it, as the heading counts it', () => {
    const work = count({
      lots: [{ lot_id: lotC, state: 'question', waits: ['research', 'images'] }],
      questions: [{ lot_id: lotC, state: 'open' }],
      jobs: [],
      researchOwned: none,
      liveLotIds: new Set(),
    })
    assert.deepEqual(work.examine, { ...zero, questions: 1 })
    assert.deepEqual(work.held, { research: noHold, images: noHold })
  })

  test('a question kept through a new search or a failed one counts for the heading, not the row', () => {
    for (const state of ['searching', 'unavailable'] as const) {
      const work = count({
        lots: [{ lot_id: lotA, state, waits: ['research', 'images'] }],
        questions: [{ lot_id: lotA, state: 'open' }],
        jobs: [],
        researchOwned: none,
        liveLotIds: new Set([lotA]),
      })
      assert.strictEqual(work.open_questions, 1, state)
      assert.strictEqual(work.examine.questions, 0, state)
      assert.strictEqual(work.examine[state], 1, state)
      // The successors wait for the search, not for a choice.
      assert.deepEqual(work.held.research, { choice: 0, other: 1 }, state)
    }
  })

  test('a question asked of an identity that has since changed waits on Match, not the operator', () => {
    const work = count({
      lots: [{ lot_id: lotA, state: 'question', waits: ['research', 'images'] }],
      questions: [{ lot_id: lotA, state: 'open' }],
      jobs: [],
      researchOwned: none,
      answerable: none,
      liveLotIds: new Set([lotA]),
    })
    assert.deepEqual(work.examine, { ...zero, waiting_questions: 1, unsettled: 1 })
    assert.strictEqual(work.open_questions, 1)
    assert.deepEqual(work.held.research, { choice: 0, other: 1 })
  })

  test('a stage is held until it finishes the lot, whatever the stored waits say', () => {
    // Check again on a clear lot keeps its empty waits, but the pending search holds both stages.
    const rechecked: Lot = { lot_id: lotA, state: 'searching', waits: [] }
    const live = new Set([lotA])
    const queued = count({
      lots: [rechecked],
      questions: [],
      jobs: [job(lotA, 'research', 'unclaimed'), job(lotA, 'images', 'queued')],
      researchOwned: none,
      liveLotIds: live,
    })
    assert.deepEqual(queued.held, {
      research: { choice: 0, other: 1 },
      images: { choice: 0, other: 1 },
    })
    // Once both have finished the lot, nothing is held, and the search is Research's.
    const done = count({
      lots: [rechecked],
      questions: [],
      jobs: [job(lotA, 'research', 'ready'), job(lotA, 'images', 'ready')],
      researchOwned: live,
      liveLotIds: live,
    })
    assert.deepEqual(done.held, { research: noHold, images: noHold })
    assert.strictEqual(done.research.searching, 1)
    // Identifying holds only Images; a decision still waiting on Images holds only Images.
    for (const lot of [
      { lot_id: lotA, state: 'identifying', waits: [] },
      { lot_id: lotA, state: 'decided', waits: ['images'] },
    ] satisfies Lot[]) {
      assert.deepEqual(
        count({ lots: [lot], questions: [], jobs: [], researchOwned: none, liveLotIds: live }).held,
        { research: noHold, images: { choice: 0, other: 1 } },
        lot.state,
      )
    }
  })

  test('a held lot after Something else waits on the operator’s choice', () => {
    const work = count({
      lots: [{ lot_id: lotA, state: 'held', waits: ['research', 'images'] }],
      questions: [{ lot_id: lotA, state: 'answered' }],
      jobs: [],
      researchOwned: none,
      liveLotIds: new Set([lotA]),
    })
    assert.deepEqual(work, {
      examine: { ...zero, unsettled: 1 },
      research: zero,
      open_questions: 0,
      held: { research: { choice: 1, other: 0 }, images: { choice: 1, other: 0 } },
    })
  })

  /** A small seeded generator, so a failure prints a seed that replays it. */
  function random(seed: number) {
    let state = seed >>> 0
    return () => {
      state = (state * 1664525 + 1013904223) >>> 0
      return state / 2 ** 32
    }
  }

  const STATES = [
    'searching',
    'unavailable',
    'clear',
    'question',
    'decided',
    'held',
    'identifying',
  ] as const
  const JOB_STATES = ['unclaimed', 'queued', 'running', 'ready', 'failed']

  test('Match work keeps its counting rules for any mix of lots, jobs and Research history', () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const next = random(seed)
      const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]
      const ids = Array.from(
        { length: 1 + Math.floor(next() * 6) },
        (_, n) => `00000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`,
      )
      const lots: Lot[] = ids
        .filter(() => next() < 0.85)
        .map((lot_id) => ({
          lot_id,
          state: pick(STATES),
          waits: (['research', 'images'] as const).filter(() => next() < 0.3),
        }))
      const jobs = ids.flatMap((id) =>
        (['research', 'images'] as const)
          .filter(() => next() < 0.7)
          .map((stage) => job(id, stage, pick(JOB_STATES))),
      )
      const researchOwned = new Set(ids.filter(() => next() < 0.4))
      const liveLotIds = new Set(ids.filter(() => next() < 0.9))
      // Some asking lots' questions were asked of an identity or binding that has since changed.
      const answerableLots = new Set(ids.filter(() => next() < 0.7))
      const questions: Question[] = lots
        .filter(() => next() < 0.5)
        .map((lot) => ({
          lot_id: lot.lot_id,
          state: pick(['open', 'answered', 'superseded'] as const),
        }))
      const sequence = JSON.stringify({
        seed,
        lots,
        jobs,
        ran: [...researchOwned],
        live: [...liveLotIds],
        answerable: [...answerableLots],
      })
      const work = count({
        lots,
        questions,
        jobs,
        researchOwned,
        liveLotIds,
        answerable: answerableLots,
      })
      validate('MatchWork', work)

      const lotById = new Map(lots.map((lot) => [lot.lot_id, lot]))
      const liveRows = [...liveLotIds].map((id) => lotById.get(id))
      const unsettled = liveRows.filter((lot) => !matchSettled(lot?.state)).length
      assert.strictEqual(work.examine.unsettled + work.research.unsettled, unsettled, sequence)
      for (const stage of ['examine', 'research'] as const) {
        const own = work[stage]
        assert.ok(own.searching + own.unavailable <= own.unsettled, sequence)
      }
      const choosing = liveRows.filter(
        (lot) =>
          (lot?.state === 'question' && answerableLots.has(lot.lot_id)) || lot?.state === 'held',
      )
      for (const stage of ['research', 'images'] as const) {
        const unfinished = [...liveLotIds].filter(
          (id) =>
            !jobs.some(
              (item) => item.subject_id === id && item.stage === stage && item.state === 'ready',
            ),
        ).length
        const { choice, other } = work.held[stage]
        assert.ok(choice + other <= unfinished, `${stage} held beyond unfinished lots: ${sequence}`)
        // Only a lot waiting on the operator's choice counts as held for one.
        assert.ok(choice <= choosing.length, sequence)
      }
      // Research having run never hands a lot back to Examine.
      for (const lot of lots) {
        if (matchOwningStage(lot, researchOwned) === 'research') {
          assert.strictEqual(
            matchOwningStage(lot, new Set([...researchOwned, lot.lot_id])),
            'research',
            sequence,
          )
        }
      }
      const openQuestions = questions.filter((question) => question.state === 'open').length
      assert.strictEqual(work.open_questions, openQuestions, sequence)
      // Only a question the operator can answer now decides a row; the rest of an asking lot's
      // questions wait on Match.
      const asking = questions.filter(
        (question) =>
          question.state === 'open' && lotById.get(question.lot_id)?.state === 'question',
      )
      const answerable = asking.filter((question) => answerableLots.has(question.lot_id)).length
      assert.strictEqual(work.examine.questions + work.research.questions, answerable, sequence)
      assert.strictEqual(
        work.examine.waiting_questions + work.research.waiting_questions,
        asking.length - answerable,
        sequence,
      )
    }
  })

  test('a rebound lot isn’t searching until its search is requested', () => {
    const lot = (id: string, generation: string) => ({
      lot_id: id,
      state: 'searching' as const,
      waits: [],
      generation,
      settled_generation: '2',
    })
    const rebound = '00000000-0000-4000-8000-0000000000d1'
    const requested = '00000000-0000-4000-8000-0000000000d2'
    // The sweep requests the rebound lot's search only once Examine gives a current identity, the
    // batch isn't archived and its agents aren't paused; until then it is still to be matched.
    const work = matchWork({
      lots: [lot(rebound, '2'), lot(requested, '3')],
      questions: [],
      jobs: [],
      researchOwned: new Set<string>(),
      answerable: new Set<string>(),
      liveLotIds: new Set([rebound, requested]),
    }).examine
    assert.deepEqual([work.searching, work.unsettled], [1, 2])
  })
})
