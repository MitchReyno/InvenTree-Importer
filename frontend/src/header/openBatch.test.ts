import type { BatchAttentionDto, HeaderWorkDto, MatchWorkDto } from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import type { WorkState } from '#/components/ui'
import { openBatchView } from './openBatch'
import { mostPressing, workState, type BatchCounts } from './workSegments'

type Work = HeaderWorkDto['work'][number]
type Session = HeaderWorkDto['active_sessions'][number]

const batch = 'b0000000-0000-4000-8000-000000000001'
const stages = ['examine', 'research', 'images', 'inventory'] as const
const ACTIVE: WorkState[] = ['failed', 'waiting_for_you', 'working', 'paused', 'queued']
type Outcome = 'none' | 'ready' | 'running' | 'waiting' | 'queued' | 'failed'

function random(seed: number) {
  let state = seed

  const next = () => {
    state = (state * 1103515245 + 12345) % 2 ** 31
    return state / 2 ** 31
  }

  return {
    chance: (odds: number) => next() < odds,
    pick: <T>(options: readonly T[]) => options[Math.floor(next() * options.length)],
  }
}

type Random = ReturnType<typeof random>

const uuid = (prefix: string, index: number) =>
  `${prefix}0000000-0000-4000-8000-${String(index).padStart(12, '0')}`

/**
 * One server state's counts, derived from each lot's outcome so they can't exceed what the server
 * counts: Examine is one batch-level lead job; later stages have at most one job per lot; Match's
 * subcounts are lots it hasn't settled, each in one state, and holds only stages after the owner.
 */
function serverCounts(rng: Random): BatchCounts {
  const lots = rng.pick([1, 2, 3])
  // A quarter are finished batches, so idle and its proof are exercised.
  const finished = rng.chance(0.25)
  const outcomes: Outcome[] = finished
    ? ['none', 'ready']
    : ['none', 'ready', 'running', 'waiting', 'queued', 'failed']
  const steps = Object.fromEntries(
    stages.map((stage) => {
      const jobs = stage === 'examine' ? [rng.pick(outcomes.slice(1))] : []
      if (stage !== 'examine') {
        for (let lot = 0; lot < lots; lot += 1) {
          jobs.push(rng.pick(outcomes))
        }
      }

      const count = (outcome: Outcome) => jobs.filter((own) => own === outcome).length

      const own = {
        jobs: jobs.filter((outcome) => outcome !== 'none').length,
        ready: count('ready'),
        running: count('running'),
        waiting: count('waiting'),
        queued: count('queued'),
        failed: count('failed'),
        questions: count('waiting'),
        ready_lots: stage === 'examine' ? 0 : count('ready'),
      }
      return [stage, own]
    }),
  ) as BatchCounts['steps']

  const empty = () => ({
    questions: 0,
    waiting_questions: 0,
    searching: 0,
    unavailable: 0,
    unsettled: 0,
  })

  const match: MatchWorkDto = {
    examine: empty(),
    research: empty(),
    open_questions: 0,
    held: { research: { choice: 0, other: 0 }, images: { choice: 0, other: 0 } },
  }
  for (let lot = 0; lot < lots; lot += 1) {
    if (finished || !rng.chance(0.4)) {
      continue
    }
    const owner = rng.pick(['examine', 'research'] as const)
    const own = match[owner]
    own.unsettled += 1
    const state = rng.pick(['questions', 'waiting_questions', 'searching', 'unavailable', 'plain'])
    if (state !== 'plain') {
      own[state as keyof typeof own] += 1
    }
    match.open_questions += state === 'questions' ? 1 : 0
    // A hold is a queued successor job Match keeps waiting, so there must be one to hold.
    const kind = state === 'questions' ? 'choice' : 'other'
    for (const successor of owner === 'examine'
      ? (['research', 'images'] as const)
      : (['images'] as const)) {
      const held = match.held[successor]
      if (held.choice + held.other < steps[successor].queued) {
        held[kind] += 1
      }
    }
  }
  if (rng.chance(0.15)) {
    match.archived_batch = true
  }

  return { paused: !finished && rng.chance(0.2), lots, steps, match }
}

function headerRead(rng: Random, counts: BatchCounts): HeaderWorkDto {
  const work: Work[] = []
  for (const [index, state] of ['running', 'queued', 'recovery_required', 'settled_complete']
    .filter(() => rng.chance(0.1))
    .entries()) {
    work.push({
      kind: 'import',
      id: uuid('d', index),
      batch_id: batch,
      stage: 'inventory',
      state,
      steps: [],
      steps_complete: true,
    } as Work)
  }
  // The header's own Processing jobs and sessions, possibly older than the attention read.
  const sessions: Session[] = stages
    .filter(() => rng.chance(0.1))
    .map(
      (stage, index) =>
        ({
          attempt_id: uuid('a', index),
          batch_id: batch,
          job_id: uuid('c', index),
          stage,
          state: 'running',
          selection: null,
          actual_model: null,
          progress: 'responding',
          occupies_lane: rng.chance(0.5),
          session_state: 'running',
          latest_status: null,
          current: true,
        }) as Session,
    )

  return {
    actor_id: uuid('e', 1),
    target_id: uuid('e', 2),
    target_context_id: uuid('e', 3),
    observed_at: '2026-12-11T10:00:00Z',
    work,
    active_sessions: sessions,
    work_truncated: rng.chance(0.15),
    sessions_truncated: rng.chance(0.1),
    lane_occupied: rng.chance(0.1),
    paused_batches: [],
    paused_truncated: false,
    batch_steps: [{ batch_id: batch, ...counts, match_work: counts.match }],
    match_batches: [batch],
  } as HeaderWorkDto
}

function attentionRead(counts: BatchCounts): BatchAttentionDto {
  return {
    batch_id: batch,
    processing: {
      paused: counts.paused,
      lots: counts.lots,
      steps: counts.steps,
      match_work: counts.match,
    },
  } as unknown as BatchAttentionDto
}

describe('openBatchView over two reads in either order', () => {
  it('derives the pill, spinner, headline state and idle from the one set of counts it shows', () => {
    for (let seed = 1; seed <= 600; seed += 1) {
      const rng = random(seed)
      // Two server states seen at different times: the header read's, and the attention read's.
      const header = headerRead(rng, serverCounts(rng))
      const attention = attentionRead(serverCounts(rng))
      const countsFromAttention = rng.chance(0.5)
      const fresh = rng.chance(0.85)
      const view = openBatchView({
        data: header,
        batchId: batch,
        attention,
        countsFromAttention,
        unavailable: false,
        fresh,
      })
      const context = `seed ${seed}: ${JSON.stringify({ countsFromAttention, fresh, view })}`

      const rows = view.rows.map((row) => row.state)
      const activeRows = rows.filter((state) => ACTIVE.includes(state))
      expect(view.counts, context).toEqual(
        countsFromAttention
          ? {
              paused: attention.processing.paused,
              lots: attention.processing.lots,
              steps: attention.processing.steps,
              match: attention.processing.match_work,
            }
          : expect.objectContaining({ lots: header.batch_steps![0].lots }),
      )
      expect(view.pill, context).toBe(activeRows.length ? mostPressing(activeRows) : undefined)
      expect(view.listed, context).toBe(activeRows.length > 0)
      expect(view.spinning, context).toBe(fresh && rows.includes('working'))

      if (!fresh) {
        expect([view.summary.state, view.summary.idle], context).toEqual([undefined, false])
        continue
      }
      const imports = header.work.map((item) => workState(item.state))
      const laneHeld =
        header.lane_occupied || header.active_sessions.some((session) => session.occupies_lane)
      const states = [
        ...activeRows,
        ...imports.filter((state) => ACTIVE.includes(state)),
        ...(laneHeld ? ['working' as const] : []),
      ]
      const expected = mostPressing(states)
      if (expected) {
        expect(view.summary.state, context).toBe(expected)
        expect(view.summary.idle, context).toBe(false)
      } else {
        // Idle needs proof: no cut work or session list.
        const proven = !header.work_truncated && !header.sessions_truncated
        expect(view.summary.idle, context).toBe(proven)
      }
      // Agents are named only from the read the rows came from.
      if (countsFromAttention) {
        expect(view.summary.headline, context).not.toMatch(/^\d+\+? agents? working/)
      }
    }
  })
})
