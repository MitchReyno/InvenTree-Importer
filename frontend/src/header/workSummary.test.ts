import type { HeaderWorkDto, MatchWorkDto } from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import { importRun } from '#/test/header-work'
import type { BatchCounts } from './workSegments'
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
    batch_steps: [],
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
          job('examine', 'waiting_for_user'),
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
        active_sessions: [session('research', { state: 'cancelled' })],
      }),
    })

    expect(summary).toMatchObject({ headline: '1 agent working', state: 'working', idle: false })
  })

  it('shows a lane in use when another batch’s session holds it', () => {
    const summary = workSummary({
      ...inBatch,
      data: read({ active_sessions: [session('images', { batch_id: other })] }),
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

    const failedImport = importRun({
      id: 'd0000000-0000-4000-8000-0000000000f1',
      batch_id: batch,
      state: 'recovery_required',
    })

    it('names a failed import after Processing finished, never idle', () => {
      const summary = workSummary({
        ...inBatch,
        data: read({ work: [failedImport] }),
        counts: counted(match({})),
      })

      expect(summary).toMatchObject({ headline: 'Import failed · 1', state: 'failed', idle: false })
    })

    it('says an import left changes out, not that it failed, once nothing can be recovered', () => {
      const left = importRun({
        ...failedImport,
        state: 'settled_incomplete',
        round_need: 'not_made',
      })
      const headline = 'Some import changes weren’t made'
      const working = importRun({
        id: 'd0000000-0000-4000-8000-0000000000f2',
        batch_id: batch,
        state: 'running',
      })
      for (const counts of [counted(match({})), undefined]) {
        const alone = workSummary({ ...inBatch, data: read({ work: [left] }), counts })
        expect(alone).toMatchObject({ headline, state: 'waiting_for_you', importId: left.id })
        const both = workSummary({ ...inBatch, data: read({ work: [left, working] }), counts })
        expect(both).toMatchObject({ headline: 'Import working', detail: headline })
        const failed = { ...failedImport, id: working.id }
        const worse = workSummary({ ...inBatch, data: read({ work: [left, failed] }), counts })
        expect(worse).toMatchObject({ headline: 'Import failed · 1', detail: headline })
        expect(worse.importId).toBe(failed.id)
      }
    })

    it('says what was left out while another check of the import is queued', () => {
      const run = importRun(
        { ...failedImport, state: 'queued', round_need: 'not_made' },
        { inventory: 'mixed' },
      )
      for (const counts of [counted(match({})), undefined]) {
        const summary = workSummary({ ...inBatch, data: read({ work: [run] }), counts })
        expect(summary).toMatchObject({
          headline: 'Some import changes weren’t made',
          state: 'waiting_for_you',
          importId: run.id,
        })
      }
    })

    it('says a complete import waits for the operator once a check misses what it made', () => {
      const complete = importRun({ ...failedImport, state: 'settled_complete' })
      const missing = importRun({ ...complete, round_need: 'recover' })

      const of = (run: typeof complete) =>
        workSummary({ ...inBatch, data: read({ work: [run] }), counts: counted(match({})) })

      expect(of(complete)).toMatchObject({ idle: true })
      expect(of(missing)).toMatchObject({ state: 'waiting_for_you', importId: missing.id })
    })

    it('says an approved import nobody queued waits for the operator', () => {
      const approved = { ...failedImport, state: 'queued' } as const
      const run = importRun(approved, { dispatch: 'not_requested' })
      for (const counts of [counted(match({})), undefined]) {
        const summary = workSummary({ ...inBatch, data: read({ work: [run] }), counts })
        expect(summary).toMatchObject({ state: 'waiting_for_you', importId: run.id, idle: false })
        expect(summary.headline).not.toMatch(/queued/)
      }
    })

    it('names an import at work before another that failed, with or without counts', () => {
      const running = importRun({
        id: 'd0000000-0000-4000-8000-0000000000f2',
        batch_id: batch,
        state: 'running',
      })
      const data = read({ work: [failedImport, running] })
      for (const counts of [counted(match({})), undefined]) {
        expect(workSummary({ ...inBatch, data, counts })).toMatchObject({
          headline: 'Import working',
          state: 'working',
          importId: running.id,
          detail: 'Import failed · 1',
        })
      }
      // What Processing failed still leads, and what waits for the operator does too.
      const research = { research: { ...step, jobs: 1, failed: 1 } }
      expect(workSummary({ ...inBatch, data, counts: counted(match({}), research) })).toMatchObject(
        {
          headline: 'Research failed · 1',
          detail: 'Import failed · 1',
        },
      )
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

    it('names the working row, not an older read’s import', () => {
      const importRunning = importRun({ ...failedImport, state: 'running' })
      const summary = workSummary({
        ...inBatch,
        data: read({ work: [importRunning] }),
        counts: counted(match({}), { research: { ...step, jobs: 1, running: 1 } }),
      })

      expect(summary).toMatchObject({ headline: 'Research working', state: 'working' })
    })

    it('names the working row, not the sessions, whatever a cancelled attempt still holds', () => {
      const summary = workSummary({
        ...inBatch,
        data: read({
          active_sessions: [
            session('research'),
            session('research', { current: false, state: 'cancelled' }),
          ],
        }),
        counts: counted(match({}), { research: { ...step, jobs: 2, running: 1, ready: 1 } }),
      })

      expect(summary).toMatchObject({ headline: 'Research working', state: 'working' })
    })

    it('keeps the batch’s own count of what failed when the work list is cut', () => {
      const summary = workSummary({
        ...inBatch,
        data: read({ work_truncated: true }),
        counts: counted(match({}), { research: { ...step, jobs: 1, failed: 1 } }),
      })

      expect(summary.headline).toBe('Research failed · 1')
    })

    it('says status incomplete, not idle, when the work list is cut', () => {
      const summary = workSummary({
        ...inBatch,
        data: read({ work_truncated: true }),
        counts: counted(match({})),
      })

      expect(summary).toMatchObject({ headline: 'Status incomplete', idle: false })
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
        work: [job('research', 'failed'), job('images', 'running')],
        active_sessions: [session('images')],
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
        }),
      }).headline,
    ).toBe('1 agent working')
  })

  it('scopes its headline to one batch and names that batch', () => {
    const summary = workSummary({
      ...outside,
      data: read({
        work: [
          job('images', 'running', { batch_id: other }),
          job('research', 'waiting_for_user', { batch_id: batch }),
        ],
        active_sessions: [session('images', { batch_id: other })],
      }),
    })

    expect(summary).toMatchObject({ headline: 'Research waiting for you · 1', batchId: batch })
  })

  it('names the working batch when nothing waits', () => {
    const summary = workSummary({
      ...outside,
      data: read({
        work: [job('images', 'running', { batch_id: other })],
        active_sessions: [session('images', { batch_id: other })],
      }),
    })

    expect(summary).toMatchObject({ headline: '1 agent working', batchId: other })
  })
})
