import type { HeaderWorkDto, MatchWorkDto } from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import {
  jobState,
  batchPaused,
  batchQuestions,
  stageLinkStep,
  stageSearching,
  mostPressing,
  workPill,
  workState,
  processingSegments,
  segmentSteps,
  stageCountText,
  stagePillWord,
  stageReason,
  stageStatus,
  type BatchCounts,
  type StageCounts,
} from './workSegments'
import { importRun } from '#/test/header-work'

type WorkItem = HeaderWorkDto['work'][number]
type Session = HeaderWorkDto['active_sessions'][number]

const batch = 'b0000000-0000-4000-8000-000000000001'
const none: StageCounts = {
  jobs: 0,
  ready: 0,
  running: 0,
  waiting: 0,
  queued: 0,
  questions: 0,
  failed: 0,
  ready_lots: 0,
}

function counts(
  steps: Partial<Record<keyof BatchCounts['steps'], Partial<StageCounts>>>,
  lots = 12,
  paused = false,
): BatchCounts {
  return {
    paused,
    lots,
    steps: {
      examine: { ...none, ...steps.examine },
      research: { ...none, ...steps.research },
      images: { ...none, ...steps.images },
    },
  }
}

function job(stage: string, state: string, id = 1): WorkItem {
  return {
    kind: 'processing',
    id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    batch_id: batch,
    attempt_id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    stage,
    state,
    input_current: true,
    blocked_code: null,
    steps: [{ stage, state }],
    steps_complete: false,
  } as WorkItem
}

const states = (steps: ReturnType<typeof processingSegments>) => steps.map((step) => step.state)

describe('processingSegments', () => {
  it('reads the most pressing state of each stage: failed, working, paused, waiting, queued, done', () => {
    const steps = processingSegments(
      [],
      counts({
        examine: { jobs: 1, ready: 1 },
        // Working and failed jobs together: the failure is what needs the operator.
        research: { jobs: 12, running: 2, failed: 1, ready_lots: 7 },
        images: { jobs: 12, waiting: 1, queued: 2, ready_lots: 9 },
      }),
      false,
    )

    expect(states(steps)).toEqual(['done', 'failed', 'waiting_for_you'])
  })

  it('keeps a turn still running after the pause working, and pauses the unfinished rest', () => {
    const steps = processingSegments(
      [],
      counts(
        {
          examine: { jobs: 1, ready: 1, ready_lots: 0 },
          research: { jobs: 12, running: 1, ready_lots: 7 },
          images: { jobs: 12, ready: 9, ready_lots: 9 },
        },
        12,
        true,
      ),
      true,
    )

    expect(states(steps)).toEqual(['done', 'working', 'paused'])
    // The paused stage keeps its ready share.
    expect(steps[2].fraction).toBe(0.75)
  })

  it('never calls a stage with no jobs yet done', () => {
    const empty = processingSegments([], counts({}, 12), false)
    expect(states(empty)).toEqual(['not_started', 'not_started', 'not_started'])

    const noLots = processingSegments([], counts({ research: { jobs: 1, ready: 1 } }, 0), false)
    expect(noLots[1].state).toBe('not_started')
  })

  it('fills a lot stage to its ready lots, and draws Examine by its lead job', () => {
    const steps = processingSegments(
      [],
      counts({
        examine: { jobs: 1, running: 1 },
        research: { jobs: 12, running: 2, ready_lots: 7 },
        images: { jobs: 12, ready: 12, ready_lots: 12 },
      }),
      false,
    )

    expect(steps.map((step) => step.fraction)).toEqual([undefined, 7 / 12, 1])
    expect(steps[2].state).toBe('done')
  })

  it('fills nothing without counts, and reads uncounted stages from their retained jobs', () => {
    const steps = processingSegments(
      [job('examine', 'running', 1), job('research', 'waiting_for_user', 2)],
      undefined,
      false,
    )

    expect(states(steps)).toEqual(['working', 'waiting_for_you', 'not_started'])
    expect(steps.every((step) => step.fraction === undefined)).toBe(true)
  })

  it('reads an uncounted parked job queued, as its pill and Details do', () => {
    const parked = { ...job('research', 'waiting_for_user', 2), parked: true as const }
    const steps = processingSegments([parked], undefined, false)

    expect(steps[1].state).toBe('queued')
    expect(jobState(parked)).toBe('queued')
  })

  it('reads an uncounted interrupted job whose session can’t resume as failed', () => {
    const unresumable = {
      ...job('research', 'interrupted', 2),
      resume_unavailable: true as const,
    }
    const steps = processingSegments([unresumable], undefined, false)

    expect(steps[1].state).toBe('failed')
    expect(jobState(unresumable)).toBe('failed')
    // One a message resumes still waits for the operator.
    expect(jobState(job('research', 'interrupted', 3))).toBe('waiting_for_you')
  })

  it('reads Examine waiting on questions as waiting for you, even with its lead job ready', () => {
    const steps = processingSegments(
      [],
      counts({ examine: { jobs: 1, ready: 1, questions: 2 } }),
      false,
    )

    expect(steps[0].state).toBe('waiting_for_you')
    expect(steps.some((step) => step.state === 'working')).toBe(false)
  })

  it('pauses an uncounted batch from the header’s list of paused batches', () => {
    const data = { paused_batches: [{ batch_id: batch, title: 'Heyyy' }] } as HeaderWorkDto
    const paused = batchPaused(data, batch, undefined)
    const steps = processingSegments([job('research', 'queued')], undefined, paused)

    expect(paused).toBe(true)
    expect(steps[1].state).toBe('paused')
  })

  it('takes the pause from the read the counts came from, else from the header’s paused list', () => {
    const header = (paused: boolean) =>
      ({
        paused_batches: paused ? [{ batch_id: batch, title: 'Heyyy' }] : [],
        paused_truncated: false,
        batch_steps: [],
      }) as unknown as HeaderWorkDto

    // A row's state and its pause come from one read, whichever the counts are from.
    expect(batchPaused(header(true), batch, counts({}, 12, false))).toBe(false)
    expect(batchPaused(header(false), batch, counts({}, 12, true))).toBe(true)
    // Uncounted, the header's paused list decides.
    expect(batchPaused(header(true), batch, undefined)).toBe(true)
    expect(batchPaused(header(false), batch, undefined)).toBe(false)
  })
})

describe('stage rows', () => {
  const working = counts({
    examine: { jobs: 1, ready: 1, questions: 2 },
    research: { jobs: 12, running: 2, ready_lots: 7 },
    images: { jobs: 12, running: 1, ready_lots: 9 },
  })

  it('counts lots formed and questions for Examine, and ready lots after it', () => {
    expect(stageCountText('examine', working)).toBe('12 lots formed · 2 questions')
    expect(stageCountText('research', working)).toBe('7 of 12 lots')
    expect(stageCountText('research', undefined)).toBe('')
  })

  it('says how many are working, else the state word', () => {
    expect(stagePillWord('working', working.steps.research)).toBe('2 working')
    expect(stagePillWord('working', undefined)).toBe('Working')
    expect(stagePillWord('queued', working.steps.images)).toBe('Queued')
    expect(stagePillWord('waiting_for_you', working.steps.examine)).toBe('Waiting for you')
  })

  it('gives a plain reason for a stage waiting on earlier ones', () => {
    expect(stageReason('images', 'queued', working)).toBe('Waiting to start')
    expect(stageReason('research', 'not_started', counts({}, 0))).toBe(
      'Starts when Examine forms lots',
    )
    expect(stageReason('images', 'paused', working)).toBe('Paused at 9 of 12 lots')
    expect(stageReason('research', 'done', working)).toBe('Every lot is done')
  })

  it('says how many lots failed, as some never had an attempt', () => {
    const failed = counts({
      research: { failed: 2 },
      images: { failed: 1 },
      examine: { failed: 1 },
    })

    expect(stageReason('research', 'failed', failed)).toMatch(/^2 lots failed;/)
    expect(stageReason('images', 'failed', failed)).toMatch(/^1 lot failed;/)
    expect(stageReason('examine', 'failed', failed)).toMatch(/^This step failed;/)
    expect(stageReason('research', 'failed', undefined)).toMatch(/^This step failed;/)
  })

  const session = (overrides: Partial<Session>): Session => ({
    attempt_id: 'a0000000-0000-4000-8000-000000000001',
    batch_id: batch,
    job_id: 'a0000000-0000-4000-8000-000000000001',
    stage: 'research',
    state: 'running',
    selection: null,
    actual_model: null,
    progress: 'responding',
    occupies_lane: true,
    session_state: 'running',
    latest_status: { text: 'Reading the datasheet', at: '2026-11-23T03:00:00.000Z' },
    current: true,
    ...overrides,
  })

  it('takes the newest line of a stage’s current, uncancelled attempts', () => {
    const lines = [
      session({ latest_status: { text: 'Older line', at: '2026-11-23T02:00:00.000Z' } }),
      session({}),
      session({
        stage: 'images',
        latest_status: { text: 'Images', at: '2026-11-23T04:00:00.000Z' },
      }),
    ]
    expect(stageStatus('research', lines)?.text).toBe('Reading the datasheet')
    expect(stageStatus('examine', lines)).toBeUndefined()
  })

  it('never takes a line from a cancelled attempt still holding its slot', () => {
    const held = [
      session({ state: 'cancelled', current: true }),
      session({ current: false, latest_status: { text: 'Earlier', at: '2026-11-23T05:00:00Z' } }),
    ]
    expect(stageStatus('research', held)).toBeUndefined()
  })

  it('gives a counted row only the line of a session behind its cause', () => {
    // One Research group failed while another runs: the failed row gives its own reason.
    const running = [session({})]
    const failed = processingSegments(
      [],
      counts({ research: { jobs: 2, failed: 1, running: 1 } }),
      false,
    )
    expect(failed[1].cause).toBe('failed')
    expect(stageStatus('research', running, failed[1])).toBeUndefined()
    const failing = [
      ...running,
      session({
        state: 'failed',
        occupies_lane: false,
        latest_status: { text: 'Couldn’t read the datasheet', at: '2026-11-23T02:00:00.000Z' },
      }),
    ]
    expect(stageStatus('research', failing, failed[1])?.text).toBe('Couldn’t read the datasheet')
    const working = processingSegments([], counts({ research: { jobs: 1, running: 1 } }), false)
    expect(stageStatus('research', running, working[1])?.text).toBe('Reading the datasheet')
    // A finished row gives its reason; an uncounted one keeps the newest line.
    const done = processingSegments(
      [],
      counts({ research: { jobs: 12, ready: 12, ready_lots: 12 } }),
      false,
    )
    expect(stageStatus('research', running, done[1])).toBeUndefined()
    expect(stageStatus('research', running)?.text).toBe('Reading the datasheet')
  })
})

describe('workPill', () => {
  // Written out by hand: an interrupted attempt continues on a message, unless its session can't resume.
  it.each([
    ['interrupted', null, { state: 'waiting_for_you', label: 'Interrupted' }],
    ['interrupted', 'interrupted', { state: 'waiting_for_you', label: 'Interrupted' }],
    ['interrupted', 'resume_unavailable', { state: 'failed' }],
    ['failed', 'failed', { state: 'failed' }],
    ['resume_unavailable', null, { state: 'failed' }],
    ['running', 'running', { state: 'working' }],
  ] as const)('reads a %s attempt whose session is %s as %o', (state, sessionState, pill) => {
    expect(workPill(state, sessionState)).toEqual(pill)
  })
})

describe('workState', () => {
  it.each([
    // Processing jobs
    ['queued', 'queued'],
    ['running', 'working'],
    ['waiting_for_user', 'waiting_for_you'],
    ['waiting_for_login', 'waiting_for_you'],
    ['waiting_for_capacity', 'queued'],
    ['ready', 'done'],
    ['failed', 'failed'],
    ['cancelled', 'not_started'],
    ['superseded', 'queued'],
    // A message or a fresh session continues it, so it waits for the operator.
    ['interrupted', 'waiting_for_you'],
    // Sessions
    ['waiting_input', 'waiting_for_you'],
    ['finished', 'done'],
    ['cancelling', 'working'],
    ['resume_unavailable', 'failed'],
    // Import runs and their steps
    ['stopping', 'working'],
    ['settled_complete', 'done'],
    ['settled_incomplete', 'failed'],
    ['recovery_required', 'failed'],
    ['confirmed', 'done'],
    ['not_requested', 'not_started'],
    ['none', 'not_started'],
    ['unknown', 'waiting_for_you'],
    ['mixed', 'waiting_for_you'],
  ] as const)('reads retained %s as %s', (state, expected) => {
    expect(workState(state)).toBe(expected)
  })

  it('reads a job still holding its slot as working, whatever its logical state', () => {
    expect(workState('cancelled', { occupiesLane: true })).toBe('working')
    expect(workState('ready', { occupiesLane: true })).toBe('working')
  })

  it('reads queued work in a paused batch as paused, and a turn still running as working', () => {
    expect(workState('queued', { paused: true })).toBe('paused')
    expect(workState('waiting_for_capacity', { paused: true })).toBe('paused')
    expect(workState('running', { paused: true })).toBe('working')
    expect(workState('ready', { paused: true })).toBe('done')
  })
})

describe('mostPressing', () => {
  it('puts failures first, then what waits for the operator, then work under way', () => {
    expect(mostPressing(['done', 'working', 'failed', 'waiting_for_you'])).toBe('failed')
    expect(mostPressing(['done', 'working', 'waiting_for_you'])).toBe('waiting_for_you')
    expect(mostPressing(['done', 'queued', 'working'])).toBe('working')
    expect(mostPressing(['done', 'queued', 'paused'])).toBe('paused')
    expect(mostPressing(['done', 'not_started'])).toBe('not_started')
    expect(mostPressing(['done', 'done'])).toBe('done')
    expect(mostPressing([])).toBeUndefined()
  })
})

describe('Match within Examine and Research', () => {
  const quiet = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
  type Held = MatchWorkDto['held']['research']

  function matchCounts(
    match: {
      examine?: Partial<typeof quiet>
      research?: Partial<typeof quiet>
      held?: { research?: Partial<Held>; images?: Partial<Held> }
      /** Every open question; by default the ones the stages can answer. */
      open_questions?: number
    },
    steps: Parameters<typeof counts>[0] = {},
  ): BatchCounts {
    const held = (stage: 'research' | 'images') => ({ choice: 0, other: 0, ...match.held?.[stage] })

    const examine = { ...quiet, ...match.examine }
    const research = { ...quiet, ...match.research }
    const work: MatchWorkDto = {
      examine,
      research,
      open_questions: match.open_questions ?? examine.questions + research.questions,
      held: { research: held('research'), images: held('images') },
    }
    return { ...counts(steps), match: work }
  }

  /** A row as StageRow draws it: state, pill, reason and the step it opens. */
  function row(counted: BatchCounts, index: number, paused = false) {
    const stage = (['examine', 'research', 'images'] as const)[index]
    const step = processingSegments([], counted, paused)[index]
    return {
      state: step.state,
      pill: stagePillWord(step, counted.steps[stage], stageSearching(stage, counted)),
      reason: stageReason(stage, step, counted),
      link: stageLinkStep(stage, step),
      fraction: step.fraction,
    }
  }

  const readyLead = { examine: { jobs: 1, ready: 1 } }

  const choice = (n: number) => ({ research: { choice: n }, images: { choice: n } })

  it('asks for Resume archived batch, not a choice, when the batch is archived', () => {
    const asking = matchCounts({ examine: { questions: 1, unsettled: 1 } }, readyLead)
    const archived = { ...asking, match: { ...asking.match!, archived_batch: true as const } }

    expect(row(archived, 0)).toMatchObject({
      state: 'waiting_for_you',
      reason: 'Resume archived batch to choose a match for 1 lot',
    })
  })

  it('asks for Resume archived batch before a failed search in an archived batch can run again', () => {
    const failed = matchCounts({ examine: { unavailable: 2, unsettled: 2 } }, readyLead)
    const archived = { ...failed, match: { ...failed.match!, archived_batch: true as const } }

    expect(row(archived, 0)).toMatchObject({
      state: 'waiting_for_you',
      reason: 'Resume archived batch to search InvenTree again for 2 lots',
    })
  })

  it('asks for Resume archived batch for lots an archived batch hasn’t matched', () => {
    const unsettled = matchCounts({ examine: { unsettled: 1 } }, readyLead)
    const archived = { ...unsettled, match: { ...unsettled.match!, archived_batch: true as const } }

    expect(row(archived, 0)).toMatchObject({
      state: 'waiting_for_you',
      reason: 'Resume archived batch to match 1 lot',
    })
  })

  it('asks for Resume archived batch on the owning Research row, over the hold for it', () => {
    // Research started on the lot, then it was rebound and the batch archived.
    const rebound = matchCounts(
      { research: { unsettled: 1 }, held: { research: { other: 1 }, images: { other: 1 } } },
      { ...readyLead, research: { jobs: 1, queued: 1 }, images: { jobs: 1, queued: 1 } },
    )
    const archived = { ...rebound, match: { ...rebound.match!, archived_batch: true as const } }

    expect(row(archived, 1)).toMatchObject({
      state: 'waiting_for_you',
      reason: 'Resume archived batch to match 1 lot',
      link: 'match',
    })
    // Images doesn't own the lot: it keeps the hold's reason.
    expect(row(archived, 2).reason).toBe('1 lot waiting for Match')
  })

  it('lists Examine, Research and Images, never Inventory', () => {
    for (const read of [undefined, counts({}), matchCounts({})]) {
      expect(processingSegments([], read, false).map((step) => step.label)).toEqual([
        'Examine',
        'Research',
        'Images',
      ])
    }
  })

  it('shows a match question on Examine and holds Research and Images for the choice only', () => {
    // Two lots ask and three search: the successors name the two choices, not the searches.
    const asking = matchCounts(
      {
        examine: { questions: 2, searching: 3, unsettled: 5 },
        held: { research: { choice: 2, other: 3 }, images: { choice: 2, other: 3 } },
      },
      // The jobs Match holds are queued, as the server counts them.
      { ...readyLead, research: { jobs: 5, queued: 5 }, images: { jobs: 5, queued: 5 } },
    )

    expect(row(asking, 0)).toEqual({
      state: 'waiting_for_you',
      pill: 'Waiting for you',
      reason: '2 lots need you to choose a match',
      link: 'match',
      fraction: 7 / 12,
    })
    for (const index of [1, 2]) {
      expect(row(asking, index)).toMatchObject({
        state: 'queued',
        reason: '2 lots held for a match choice',
        link: 'match',
      })
    }
    expect(stageCountText('examine', asking)).toBe('12 lots formed · 2 questions')
  })

  it('says a successor waits for Match when nothing waits on a choice', () => {
    const searching = matchCounts(
      {
        examine: { searching: 3, unsettled: 3 },
        held: { research: { other: 3 }, images: { other: 3 } },
      },
      { ...readyLead, research: { jobs: 3, queued: 3 } },
    )
    expect(row(searching, 0)).toMatchObject({
      state: 'working',
      pill: 'Searching 3',
      reason: 'Searching InvenTree for 3 lots',
      link: 'match',
    })
    expect(row(searching, 1)).toMatchObject({ reason: '3 lots waiting for Match', link: 'match' })
  })

  it('keeps an agent turn running ahead of a search, with its own pill, reason and link', () => {
    const both = matchCounts(
      { examine: { searching: 2, unsettled: 2 } },
      { examine: { jobs: 1, running: 1 } },
    )
    expect(row(both, 0)).toMatchObject({
      state: 'working',
      pill: '1 working',
      reason: 'An agent is working on this step',
      link: 'examine',
    })
  })

  it('lets one cause decide a row where an agent waits and Match asks', () => {
    // Research waits on an agent question for one lot while another lot's recheck failed.
    const mixed = matchCounts(
      { research: { unavailable: 1, unsettled: 1 } },
      { ...readyLead, research: { jobs: 2, waiting: 1, questions: 1, ready: 1, ready_lots: 1 } },
    )
    expect(row(mixed, 1)).toMatchObject({
      state: 'waiting_for_you',
      reason: 'InvenTree couldn’t be searched for 1 lot',
      link: 'match',
    })
  })

  it('shows Match questions and searches on a paused batch, as Match doesn’t pause', () => {
    const asking = matchCounts({ examine: { questions: 1, unsettled: 1 } }, readyLead)
    expect(row({ ...asking, paused: true }, 0, true)).toMatchObject({
      state: 'waiting_for_you',
      link: 'match',
      reason: '1 lot needs you to choose a match',
    })
    const searching = matchCounts({ research: { searching: 1, unsettled: 1 } }, readyLead)
    expect(row({ ...searching, paused: true }, 1, true).state).toBe('working')
    // A row with no Match work still pauses.
    expect(row({ ...asking, paused: true }, 2, true).state).toBe('paused')
  })

  it('counts Examine done only once its lead is ready and every lot has settled', () => {
    expect(row(matchCounts({ examine: { unsettled: 2 } }, readyLead), 0)).toMatchObject({
      state: 'queued',
      fraction: 10 / 12,
      reason: '2 lots still to be matched',
      link: 'match',
    })
    expect(row(matchCounts({}, readyLead), 0)).toMatchObject({
      state: 'done',
      fraction: 1,
      reason: 'Examine finished',
      link: 'examine',
    })
  })

  it('holds a successor for a choice ahead of a pause-free queue, but never a finished one', () => {
    const recheck = matchCounts(
      { research: { unavailable: 1, unsettled: 1 } },
      {
        ...readyLead,
        research: { jobs: 12, ready: 11, ready_lots: 11 },
        images: { jobs: 12, ready: 12, ready_lots: 12 },
      },
    )
    expect(processingSegments([], recheck, false).map((step) => step.state)).toEqual([
      'done',
      'waiting_for_you',
      'done',
    ])
    expect(row(matchCounts({ held: choice(1) }, readyLead), 2).reason).toBe(
      '1 lot held for a match choice',
    )
  })

  it('shows a question kept through a new search as the search, and still counts it in the heading', () => {
    // Check again on an asked lot: the question stays open but can't be answered until it settles.
    for (const state of ['searching', 'unavailable'] as const) {
      const rechecked = matchCounts(
        {
          examine: { [state]: 1, unsettled: 1 },
          open_questions: 1,
          held: { research: { other: 1 } },
        },
        readyLead,
      )
      expect(row(rechecked, 0)).toMatchObject({
        link: 'match',
        reason:
          state === 'searching'
            ? 'Searching InvenTree for 1 lot'
            : 'InvenTree couldn’t be searched for 1 lot',
      })
      expect(row(rechecked, 1).reason).toBe('1 lot waiting for Match')
      expect(batchQuestions(rechecked)).toBe(1)
    }
  })

  it('says a question asked of a changed identity waits for Match, not for a choice', () => {
    const waiting = matchCounts(
      {
        research: { waiting_questions: 1, unsettled: 1 },
        held: { images: { other: 1 } },
        open_questions: 1,
      },
      { ...readyLead, research: { jobs: 1, ready: 1, ready_lots: 1 } },
    )
    expect(row(waiting, 1)).toMatchObject({
      state: 'queued',
      reason: '1 match question waits for Match to search again',
      link: 'match',
    })
    expect(batchQuestions(waiting)).toBe(1)
  })

  it('keeps every row’s state, pill, reason and link on one cause, for any mix', () => {
    let state = 7

    const next = () => {
      state = (state * 1664525 + 1013904223) >>> 0
      return state / 2 ** 32
    }

    const n = (max: number) => Math.floor(next() * (max + 1))

    const stageCounts = () => ({
      jobs: n(3),
      ready: n(2),
      running: n(1) * n(1),
      waiting: n(1) * n(1),
      queued: n(3),
      questions: n(1) * n(1),
      failed: n(1) * n(1) * n(1),
      ready_lots: n(12),
    })

    const own = () => {
      const unsettled = n(4)
      const questions = Math.min(n(2), unsettled)
      const searching = Math.min(n(2), unsettled - questions)
      const unavailable = Math.min(n(1), unsettled - questions - searching)
      return {
        questions,
        waiting_questions: Math.min(n(1), unsettled - questions - searching - unavailable),
        searching,
        unavailable,
        unsettled,
      }
    }

    for (let seed = 0; seed < 500; seed += 1) {
      const counted = matchCounts(
        {
          examine: own(),
          research: own(),
          held: { research: { choice: n(2), other: n(2) }, images: { choice: n(2), other: n(2) } },
        },
        { examine: stageCounts(), research: stageCounts(), images: stageCounts() },
      )
      const paused = next() < 0.2
      const sample = JSON.stringify({ seed, paused, counted })
      for (const index of [0, 1, 2]) {
        const shown = row({ ...counted, paused }, index, paused)
        const step = processingSegments([], { ...counted, paused }, paused)[index]
        // The link goes to Match exactly when Match decides the row, and its reason says why.
        expect(shown.link === 'match', sample).toBe(step.cause?.startsWith('match_') ?? false)
        expect(shown.reason, sample).not.toBe('')
        // A running agent always shows its count; a search only when nothing else works.
        if (step.cause === 'agent_running') {
          expect(shown.pill, sample).toMatch(/working$/)
        }
        if (step.cause === 'match_searching') {
          expect(shown.pill, sample).toMatch(/^Searching \d+$/)
        }
        // Match's questions and failed searches never read as paused.
        const stage = (['examine', 'research', 'images'] as const)[index]
        const work = stage === 'images' ? undefined : counted.match?.[stage]
        if (
          work &&
          work.questions + work.unavailable > 0 &&
          step.cause !== 'failed' &&
          step.cause !== 'agent_running'
        ) {
          expect(shown.state, sample).toBe('waiting_for_you')
        }
      }
    }
  })
})

describe('an import run’s steps', () => {
  const inventory = (...run: Parameters<typeof importRun>) =>
    segmentSteps(importRun(...run)).find((step) => step.label === 'Inventory')?.state

  const run = (state: 'running' | 'stopping' | 'recovery_required' | 'settled_complete') => ({
    id: batch,
    batch_id: batch,
    state,
  })

  it('are working while the runner waits for an answer, whatever isn’t known yet', () => {
    expect(inventory(run('running'), { inventory: 'unknown' })).toBe('working')
    expect(inventory(run('stopping'), { inventory: 'mixed' })).toBe('working')
  })

  it('wait for the operator, not the runner, while an approved run is not queued', () => {
    const approved = { id: batch, batch_id: batch, state: 'queued' } as const

    const steps = (dispatch: 'not_requested' | 'queued') => {
      const item = importRun(approved, { dispatch })
      return [jobState(item), ...segmentSteps(item).map(({ state }) => state)]
    }

    expect(steps('not_requested')).toEqual([
      'waiting_for_you',
      'done',
      'waiting_for_you',
      'not_started',
    ])
    expect(steps('queued')).toEqual(['queued', 'done', 'queued', 'not_started'])
  })

  it('wait for the operator once the dispatch is over, and stay done while checked again', () => {
    expect(inventory(run('recovery_required'))).toBe('waiting_for_you')
    expect(inventory(run('settled_complete'), { dispatch: 'running' })).toBe('done')
  })
})

describe('an import that needs the operator', () => {
  const run = { id: '00000000-0000-4000-8000-000000000001', batch_id: batch }
  const states = [
    'queued',
    'running',
    'stopping',
    'recovery_required',
    'settled_incomplete',
    'settled_complete',
  ] as const
  const needs = ['queue', 'recover', 'check', 'not_made'] as const
  const cases = states.flatMap((state) => needs.map((need) => [state, need] as const))

  it.each(cases)('%s and needing %s reads as waiting or failed', (state, need) => {
    const shown = jobState(importRun({ ...run, state, round_need: need }))

    const canFail = state === 'recovery_required' || state === 'settled_incomplete'
    expect(shown).toBe(canFail && need !== 'not_made' ? 'failed' : 'waiting_for_you')
  })

  it.each(states)('%s and needing nobody has a step wait only when it waits or failed', (state) => {
    for (const dispatch of ['queued', 'running', 'finished', 'interrupted'] as const) {
      for (const inventory of ['none', 'confirmed', 'mixed', 'unknown'] as const) {
        const item = importRun({ ...run, state }, { dispatch, inventory })
        const isForOperator = ['waiting_for_you', 'failed'].includes(jobState(item))
        const isWaiting = segmentSteps(item).some((step) => step.state === 'waiting_for_you')
        expect(isWaiting && !isForOperator, `${dispatch}, ${inventory}`).toBe(false)
      }
    }
  })

  const inventory = (run: Parameters<typeof importRun>[0], dispatch: 'queued' | 'finished') =>
    segmentSteps(importRun(run, { dispatch, inventory: 'mixed' })).at(-1)!.state

  it('has its inventory wait for the runner once only a queued recovery is left', () => {
    expect(inventory({ ...run, state: 'queued' }, 'queued')).toBe('queued')
    expect(inventory({ ...run, state: 'stopping' }, 'queued')).toBe('queued')
  })

  it('has its inventory wait for the operator while another change still needs them', () => {
    expect(inventory({ ...run, state: 'queued', round_need: 'not_made' }, 'queued')).toBe(
      'waiting_for_you',
    )
    expect(
      inventory({ ...run, state: 'settled_incomplete', round_need: 'not_made' }, 'finished'),
    ).toBe('waiting_for_you')
  })
})
