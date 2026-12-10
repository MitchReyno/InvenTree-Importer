import type { HeaderWorkDto, MatchWorkDto } from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import { type BatchCounts, processingSegments, workState } from './workSegments'
import { workSummary } from './workSummary'

type Work = HeaderWorkDto['work'][number]
type Session = HeaderWorkDto['active_sessions'][number]

const batch = 'b0000000-0000-4000-8000-000000000001'
const other = 'b0000000-0000-4000-8000-000000000002'

let next = 0

function id() {
  next += 1
  return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`
}

function job(stage: string, state: string, overrides: Partial<Work> = {}): Work {
  return {
    kind: 'processing',
    id: id(),
    batch_id: batch,
    attempt_id: id(),
    stage,
    state,
    input_current: true,
    occupies_lane: false,
    blocked_code: null,
    steps: [],
    steps_complete: true,
    ...overrides,
  } as Work
}

function session(stage: string, overrides: Partial<Session> = {}): Session {
  return {
    attempt_id: id(),
    batch_id: batch,
    job_id: id(),
    stage,
    state: 'running',
    selection: null,
    actual_model: null,
    progress: 'responding',
    occupies_lane: true,
    session_state: 'running',
    latest_status: null,
    current: true,
    ...overrides,
  } as Session
}

function read(overrides: Partial<HeaderWorkDto> = {}): HeaderWorkDto {
  return {
    actor_id: id(),
    target_id: id(),
    target_context_id: id(),
    observed_at: '2026-11-23T10:00:00Z',
    work: [],
    active_sessions: [],
    work_truncated: false,
    sessions_truncated: false,
    lane_occupied: false,
    paused_batches: [],
    paused_truncated: false,
    ...overrides,
  }
}

const inBatch = { batchId: batch, batchTitle: 'Bench bag', unavailable: false, fresh: true }

describe('workSummary inside a batch', () => {
  it('names a failed step with its count of failed jobs', () => {
    const summary = workSummary({
      ...inBatch,
      data: read({ work: [job('research', 'failed'), job('images', 'ready')] }),
    })

    expect(summary).toMatchObject({
      headline: 'Research failed · 1',
      short: 'Research · 1',
      state: 'failed',
      idle: false,
    })
  })

  it('names the failure first and still shows what waits for the operator', () => {
    const summary = workSummary({
      ...inBatch,
      data: read({
        work: [
          job('examine', 'waiting_for_user'),
          job('identifying', 'waiting_for_user'),
          job('research', 'failed'),
        ],
      }),
    })

    expect(summary.headline).toBe('Research failed · 1')
    expect(summary.detail).toBe('Examine waiting for you · 2')
  })

  it('names steps without counts when the work list is cut at its limit', () => {
    const summary = workSummary({
      ...inBatch,
      data: read({
        work: [job('research', 'failed'), job('research', 'failed')],
        work_truncated: true,
      }),
    })

    expect(summary.headline).toBe('Research failed')
    expect(summary.idle).toBe(false)
  })

  it('says the status is incomplete when a cut work list shows nothing failed or waiting', () => {
    const summary = workSummary({
      ...inBatch,
      data: read({ work: [job('research', 'ready')], work_truncated: true }),
    })

    expect(summary).toMatchObject({ headline: 'Status incomplete', idle: false })
  })

  it('says no agents work only with a fresh, complete read and no lane held', () => {
    const summary = workSummary({
      ...inBatch,
      data: read({ work: [job('research', 'ready'), job('examine', 'ready')] }),
    })

    expect(summary).toMatchObject({ headline: 'Bench bag · no agents working', idle: true })
  })

  it('keeps a cancelled session still holding a lane showing as working', () => {
    const summary = workSummary({
      ...inBatch,
      data: read({
        work: [job('research', 'cancelled', { occupies_lane: true })],
        active_sessions: [session('research', { state: 'cancelled', session_state: 'cancelled' })],
        lane_occupied: true,
      }),
    })

    expect(summary).toMatchObject({ headline: '1 agent working', state: 'working', idle: false })
  })

  it('shows a lane in use when the aggregate flag is set by an unlisted session', () => {
    const summary = workSummary({
      ...inBatch,
      data: read({ work: [job('research', 'ready')], lane_occupied: true }),
    })

    expect(summary).toMatchObject({ headline: 'Agent lane in use', state: 'working', idle: false })
  })

  it('withholds no agents working when only the session list is cut', () => {
    const summary = workSummary({
      ...inBatch,
      data: read({ work: [job('research', 'ready')], sessions_truncated: true }),
    })

    expect(summary).toMatchObject({ headline: 'Status incomplete', idle: false })
  })

  it('names queued work rather than claiming the batch idle', () => {
    const summary = workSummary({ ...inBatch, data: read({ work: [job('images', 'queued')] }) })

    expect(summary).toMatchObject({ headline: 'Images queued', state: 'queued', idle: false })
  })

  describe('with Match work, from the same counts as the bars', () => {
    const none = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }

    const match = (examine: Partial<typeof none>, held = 0): MatchWorkDto => ({
      examine: { ...none, ...examine },
      research: none,
      open_questions: examine.questions ?? 0,
      held: { research: { choice: 0, other: held }, images: { choice: 0, other: held } },
    })

    const quiet = read({ work: [job('examine', 'ready')] })
    const step = {
      jobs: 0,
      ready: 0,
      running: 0,
      waiting: 0,
      queued: 0,
      questions: 0,
      failed: 0,
      ready_lots: 0,
    }

    const counted = (work?: MatchWorkDto, steps: Partial<BatchCounts['steps']> = {}) => ({
      paused: false,
      lots: 1,
      steps: {
        examine: { ...step, jobs: 1, ready: 1 },
        research: step,
        images: step,
        inventory: step,
        ...steps,
      },
      ...(work ? { match: work } : {}),
    })

    it('names a match choice waiting for the operator, never idle', () => {
      const summary = workSummary({
        ...inBatch,
        data: quiet,
        counts: counted(match({ questions: 1, unsettled: 1 }, 1)),
      })

      expect(summary).toMatchObject({
        headline: 'Match waiting for you · 1',
        state: 'waiting_for_you',
        idle: false,
      })
    })

    it('asks for Resume archived batch, not a choice, in an archived batch', () => {
      const summary = workSummary({
        ...inBatch,
        data: quiet,
        counts: counted({ ...match({ questions: 1, unsettled: 1 }), archived_batch: true }),
      })

      expect(summary).toMatchObject({
        headline: 'Resume archived batch for Match · 1',
        idle: false,
      })
    })

    it('asks for Resume archived batch before a failed search can run again', () => {
      const summary = workSummary({
        ...inBatch,
        data: quiet,
        counts: counted({ ...match({ unavailable: 1, unsettled: 1 }), archived_batch: true }),
      })

      expect(summary.headline).toBe('Resume archived batch to search InvenTree again · 1')
    })

    it('names a search that couldn’t run', () => {
      const summary = workSummary({
        ...inBatch,
        data: quiet,
        counts: counted(match({ unavailable: 2 })),
      })

      expect(summary).toMatchObject({
        headline: 'Match couldn’t search InvenTree · 2',
        idle: false,
      })
    })

    it('says Match is searching rather than idle', () => {
      const summary = workSummary({
        ...inBatch,
        data: quiet,
        counts: counted(match({ searching: 1, unsettled: 1 })),
      })

      expect(summary).toMatchObject({ headline: 'Match searching InvenTree', state: 'working' })
      expect(summary.idle).toBe(false)
    })

    it('says lots still to be matched are queued rather than idle', () => {
      const summary = workSummary({
        ...inBatch,
        data: quiet,
        counts: counted(match({ unsettled: 1 })),
      })

      expect(summary).toMatchObject({ headline: 'Match queued', state: 'queued', idle: false })
    })

    it('names the stages a clear verdict queued before any claim, rather than idle', () => {
      // Research and Images wait for a group claim: counted, but not in the work list.
      const summary = workSummary({
        ...inBatch,
        data: quiet,
        counts: counted(match({}), {
          research: { ...step, jobs: 1, queued: 1 },
          images: { ...step, jobs: 1, queued: 1 },
        }),
      })

      expect(summary).toMatchObject({ headline: 'Research queued', state: 'queued', idle: false })
    })

    const failedImport = {
      kind: 'import',
      id: 'd0000000-0000-4000-8000-0000000000f1',
      batch_id: batch,
      stage: 'inventory',
      state: 'recovery_required',
      steps: [{ name: 'approval', state: 'confirmed' }],
      steps_complete: false,
    } as Work

    it('names a failed import after Processing finished, never idle', () => {
      const summary = workSummary({
        ...inBatch,
        data: read({ work: [failedImport] }),
        counts: counted(match({})),
      })

      expect(summary).toMatchObject({ headline: 'Import failed · 1', state: 'failed', idle: false })
    })

    it('says no agent working once the newer counts show the turn finished', () => {
      // The older header read still has Research's session holding the lane.
      const stale = read({
        work: [job('research', 'running')],
        active_sessions: [session('research', { occupies_lane: false })],
      })
      const summary = workSummary({
        ...inBatch,
        data: stale,
        counts: counted(match({}), { research: { ...step, jobs: 1, ready: 1, ready_lots: 1 } }),
      })

      expect(summary).toMatchObject({ headline: 'Bench bag · no agents working', idle: true })
    })

    it('says paused over a retained question, which follows as detail', () => {
      const summary = workSummary({
        ...inBatch,
        data: quiet,
        counts: {
          ...counted(match({}), { research: { ...step, jobs: 1, waiting: 1, questions: 1 } }),
          paused: true,
        },
      })

      expect(summary).toMatchObject({
        headline: 'Research paused',
        state: 'paused',
        detail: 'Research waiting for you · 1',
      })
    })

    it('queues a finished Research whose lot was rebound before its search is requested', () => {
      const summary = workSummary({
        ...inBatch,
        data: quiet,
        counts: {
          ...counted(
            { ...match({}), research: { ...none, unsettled: 1 } },
            {
              research: { ...step, jobs: 1, ready: 1, ready_lots: 1 },
              images: { ...step, jobs: 1, ready: 1, ready_lots: 1 },
            },
          ),
        },
      })

      expect(summary).toMatchObject({ headline: 'Match queued', state: 'queued', idle: false })
    })

    it('says paused when the batch is paused after Research was claimed and queued', () => {
      const listed = read({ work: [job('examine', 'ready'), job('research', 'queued')] })
      const summary = workSummary({
        ...inBatch,
        data: listed,
        counts: {
          ...counted(match({}), { research: { ...step, jobs: 1, queued: 1 } }),
          paused: true,
        },
      })

      expect(summary).toMatchObject({ state: 'paused', idle: false })
      expect(summary.headline).toMatch(/ paused$/)
    })

    it('follows the newer counts after an answer, over the older listed job still waiting', () => {
      // The header still lists the job waiting; the attention read since counts it queued.
      const listed = read({ work: [job('examine', 'ready'), job('research', 'waiting_for_user')] })
      const summary = workSummary({
        ...inBatch,
        data: listed,
        counts: counted(match({}), { research: { ...step, jobs: 1, queued: 1 } }),
      })

      expect(summary).toMatchObject({ headline: 'Research queued', state: 'queued' })
    })

    it('is idle once Match has settled', () => {
      expect(workSummary({ ...inBatch, data: quiet, counts: counted(match({})) }).idle).toBe(true)
    })
  })

  it('says what still works after what needs the operator', () => {
    const summary = workSummary({
      ...inBatch,
      data: read({
        work: [job('research', 'failed'), job('images', 'running', { occupies_lane: true })],
        active_sessions: [session('images')],
        lane_occupied: true,
      }),
    })

    expect(summary).toMatchObject({ headline: 'Research failed · 1', detail: '1 agent working' })
  })

  it('counts the agents working in the batch', () => {
    const summary = workSummary({
      ...inBatch,
      data: read({
        work: [job('research', 'running'), job('images', 'running')],
        active_sessions: [session('research'), session('images')],
        lane_occupied: true,
      }),
    })

    expect(summary.headline).toBe('2 agents working')
  })

  it('says Updating… for a stale read and Status unavailable for a failed one', () => {
    const data = read({ work: [job('research', 'failed')] })

    expect(workSummary({ ...inBatch, data, fresh: false }).headline).toBe('Updating…')
    expect(workSummary({ ...inBatch, data: undefined, fresh: false }).headline).toBe('Updating…')
    expect(workSummary({ ...inBatch, data, unavailable: true, fresh: false }).headline).toBe(
      'Status unavailable',
    )
  })

  it('never claims all done or retained work', () => {
    const summaries = [
      workSummary({ ...inBatch, data: read({ work: [job('research', 'ready')] }) }),
      workSummary({ ...inBatch, data: read() }),
    ]

    for (const summary of summaries) {
      expect(summary.headline).not.toMatch(/all done|Retained work/i)
    }
  })
})

describe('workSummary outside a batch', () => {
  const outside = { batchId: undefined, unavailable: false, fresh: true }

  it('claims neither no failures nor no agents working', () => {
    const summary = workSummary({
      ...outside,
      data: read({ work: [job('research', 'failed', { batch_id: other })] }),
    })

    expect(summary.headline).not.toMatch(/failed|no agents working|idle|nothing running/i)
    expect(summary.idle).toBe(false)
  })

  it('names waiting and active work across batches', () => {
    expect(
      workSummary({
        ...outside,
        data: read({ work: [job('research', 'waiting_for_user', { batch_id: other })] }),
      }).headline,
    ).toBe('Research waiting for you · 1')
    expect(
      workSummary({
        ...outside,
        data: read({
          work: [job('images', 'running', { batch_id: other })],
          active_sessions: [session('images', { batch_id: other })],
          lane_occupied: true,
        }),
      }).headline,
    ).toBe('1 agent working')
  })

  it('scopes its headline to one batch and names that batch', () => {
    const summary = workSummary({
      ...outside,
      data: read({
        work: [
          job('images', 'running', { batch_id: other, occupies_lane: true }),
          job('research', 'waiting_for_user', { batch_id: batch }),
        ],
        active_sessions: [session('images', { batch_id: other })],
        lane_occupied: true,
      }),
    })

    expect(summary).toMatchObject({ headline: 'Research waiting for you · 1', batchId: batch })
  })

  it('names the working batch when nothing waits', () => {
    const summary = workSummary({
      ...outside,
      data: read({
        work: [job('images', 'running', { batch_id: other, occupies_lane: true })],
        active_sessions: [session('images', { batch_id: other })],
        lane_occupied: true,
      }),
    })

    expect(summary).toMatchObject({ headline: '1 agent working', batchId: other })
  })
})

describe('workSummary inside a counted batch, over random counts', () => {
  const RANK = ['failed', 'waiting_for_you', 'working', 'paused', 'queued'] as const
  const stages = ['examine', 'research', 'images', 'inventory'] as const

  function random(seed: number) {
    let state = seed
    return (chance = 0.3) => {
      state = (state * 1103515245 + 12345) % 2 ** 31
      return state / 2 ** 31 < chance ? 1 : 0
    }
  }

  function countsFrom(bit: ReturnType<typeof random>): BatchCounts {
    const steps = Object.fromEntries(
      stages.map((stage) => {
        const own = {
          ready: bit(0.5),
          running: bit(0.15),
          waiting: bit(0.15),
          queued: bit(0.2),
          failed: bit(0.1),
        }
        const jobs = own.ready + own.running + own.waiting + own.queued + own.failed
        return [stage, { ...own, jobs, questions: own.waiting, ready_lots: own.ready }]
      }),
    ) as BatchCounts['steps']

    const stage = () => ({
      questions: bit(0.1),
      waiting_questions: bit(0.1),
      searching: bit(0.1),
      unavailable: bit(0.1),
      unsettled: bit(0.2),
    })

    const examine = stage()
    const research = stage()
    const match: MatchWorkDto = {
      examine,
      research,
      open_questions: examine.questions + research.questions,
      held: {
        research: { choice: bit(0.1), other: bit(0.1) },
        images: { choice: bit(0.1), other: bit(0.1) },
      },
      ...(bit(0.2) ? { archived_batch: true as const } : {}),
    }

    return { paused: bit(0.2) === 1, lots: 1, steps, match }
  }

  it('takes its state from the most pressing row or listed import, and is idle only with none', () => {
    const imports = ['recovery_required', 'settled_complete', 'running', 'queued'] as const
    for (let seed = 1; seed <= 400; seed += 1) {
      const bit = random(seed)
      const counts = countsFrom(bit)
      const work = imports
        .filter(() => bit(0.15))
        .map(
          (state, index) =>
            ({
              kind: 'import',
              id: `d0000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
              batch_id: batch,
              stage: 'inventory',
              state,
              steps: [],
              steps_complete: true,
            }) as Work,
        )
      const summary = workSummary({ ...inBatch, data: read({ work }), counts })
      const states = [
        ...processingSegments(work, counts, counts.paused).map((step) => step.state),
        ...work.map((item) => workState(item.state)),
      ]
      const expected = RANK.find((state) => states.includes(state))

      expect(
        { state: summary.state, idle: summary.idle },
        `seed ${seed}: ${JSON.stringify({ counts, imports: work.map((item) => item.state) })}`,
      ).toEqual({ state: expected, idle: expected === undefined })
    }
  })
})
