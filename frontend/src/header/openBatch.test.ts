import type { BatchAttentionDto, HeaderWorkDto, MatchWorkDto } from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import type { WorkState } from '#/components/ui'
import { importRun } from '#/test/header-work'
import { chipView } from './chip'
import { openBatchView, type OpenBatchInput } from './openBatch'
import { mostPressing, segmentSteps, workState, type BatchCounts } from './workSegments'

type Work = HeaderWorkDto['work'][number]
type Session = HeaderWorkDto['active_sessions'][number]

const batch = 'b0000000-0000-4000-8000-000000000001'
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

type MatchState =
  | 'none'
  | 'settled'
  | 'searching'
  | 'kept_question'
  | 'unavailable'
  | 'answerable'
  | 'unanswerable'
  | 'something_else'
  | 'identifying'

/** One lot as the server holds it: a job outcome per lot stage and its Match. */
type Lot = { jobs: Record<'research' | 'images', Outcome>; match: MatchState }

/** One server snapshot: Examine's batch-level lead job, the batch's lots and its pause. */
type Server = { lead: Exclude<Outcome, 'none'>; lots: Lot[]; paused: boolean; archived: boolean }

function server(rng: Random): Server {
  // A quarter are finished batches, so idle and its proof are exercised.
  const finished = rng.chance(0.25)
  const outcomes: Outcome[] = finished
    ? ['none', 'ready']
    : ['none', 'ready', 'running', 'waiting', 'queued', 'failed']
  const states: MatchState[] = [
    'none',
    'settled',
    'searching',
    'kept_question',
    'unavailable',
    'answerable',
    'unanswerable',
    'something_else',
    'identifying',
  ]
  const lots = Array.from({ length: rng.pick([1, 2, 3]) }, () => ({
    jobs: {
      research: rng.pick(outcomes),
      images: rng.pick(outcomes),
    },
    match: finished || rng.chance(0.5) ? ('settled' as const) : rng.pick(states),
  }))

  return {
    lead: finished ? 'ready' : rng.pick(outcomes.slice(1) as Exclude<Outcome, 'none'>[]),
    lots,
    paused: !finished && rng.chance(0.2),
    archived: rng.chance(0.15),
  }
}

/**
 * The counts the intake server reads from a snapshot: stage counts per job, and Match work as
 * `matchWork` counts it (`intake-server/src/processing/match/work.service.ts`). An unsettled lot (no Match
 * row included) holds each successor it hasn't finished, as a choice when its question can be
 * answered or it is Something else; identifying holds only Images; every open question counts in
 * `open_questions`; a searching lot counts as searching (its search requested).
 */
function countsOf(snapshot: Server) {
  const stage = (outcomes: Outcome[], lotStage: boolean) => {
    const count = (outcome: Outcome) => outcomes.filter((own) => own === outcome).length

    return {
      jobs: outcomes.filter((outcome) => outcome !== 'none').length,
      ready: count('ready'),
      running: count('running'),
      waiting: count('waiting'),
      queued: count('queued'),
      failed: count('failed'),
      questions: count('waiting'),
      ready_lots: lotStage ? count('ready') : 0,
    }
  }

  const steps = {
    examine: stage([snapshot.lead], false),
    research: stage(
      snapshot.lots.map((lot) => lot.jobs.research),
      true,
    ),
    images: stage(
      snapshot.lots.map((lot) => lot.jobs.images),
      true,
    ),
  }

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
  for (const lot of snapshot.lots) {
    if (lot.match === 'settled') {
      continue
    }
    const choice = lot.match === 'answerable' || lot.match === 'something_else'
    for (const successor of ['research', 'images'] as const) {
      const holds = lot.match !== 'identifying' || successor === 'images'
      if (holds && lot.jobs[successor] !== 'ready') {
        match.held[successor][choice ? 'choice' : 'other'] += 1
      }
    }
    // Research owns a lot once its job has been claimed (not merely queued) or Match is identifying
    // it; a lot with no Match row is Examine's.
    const claimed = !['none', 'queued'].includes(lot.jobs.research)
    const researched = lot.match === 'identifying' || (lot.match !== 'none' && claimed)
    const own = match[researched ? 'research' : 'examine']
    own.unsettled += 1
    if (lot.match === 'searching' || lot.match === 'kept_question') {
      own.searching += 1
    }
    if (lot.match === 'unavailable') {
      own.unavailable += 1
    }
    if (
      lot.match === 'answerable' ||
      lot.match === 'unanswerable' ||
      lot.match === 'kept_question'
    ) {
      match.open_questions += 1
    }
    if (lot.match === 'answerable') {
      own.questions += 1
    }
    if (lot.match === 'unanswerable') {
      own.waiting_questions += 1
    }
  }
  if (snapshot.archived) {
    match.archived_batch = true
  }

  return { paused: snapshot.paused, lots: snapshot.lots.length, steps, match }
}

const RETAINED: Partial<Record<Outcome, string>> = {
  running: 'running',
  waiting: 'waiting_for_user',
  queued: 'queued',
  failed: 'failed',
}

/** The snapshot's open Processing jobs, as the header lists them. */
function listedJobs(snapshot: Server): Work[] {
  const jobs: [string, Outcome][] = [
    ['examine', snapshot.lead],
    ...snapshot.lots.flatMap((lot) =>
      (['research', 'images'] as const).map(
        (stage) => [stage, lot.jobs[stage]] as [string, Outcome],
      ),
    ),
  ]
  return jobs.flatMap(([stage, outcome], index) => {
    const state = RETAINED[outcome]
    if (!state) {
      return []
    }
    return [
      {
        kind: 'processing',
        id: uuid('f', index),
        batch_id: batch,
        attempt_id: uuid('9', index),
        stage,
        state,
        input_current: true,
        blocked_code: null,
        steps: [],
        steps_complete: true,
      } as Work,
    ]
  })
}

function headerRead(rng: Random, snapshot: Server): HeaderWorkDto {
  const counts = countsOf(snapshot)
  const work: Work[] = listedJobs(snapshot)
  const runs = (['running', 'queued', 'recovery_required', 'settled_complete'] as const).filter(
    () => rng.chance(0.1),
  )
  for (const [index, state] of runs.entries()) {
    // A complete round can need somebody again, once a check misses what it made.
    const isMissing = state === 'settled_complete' && rng.chance(0.5)
    const need = isMissing ? { round_need: 'recover' as const } : {}
    work.push(importRun({ id: uuid('d', index), batch_id: batch, state, ...need }))
  }
  // The header's own Processing jobs and sessions, possibly older than the attention read.
  // A session per running job's current attempt, and now and then an earlier, cancelled attempt
  // of one still holding its slot until its worker is reaped.
  const running = work.filter((item) => item.kind === 'processing' && item.state === 'running')
  const sessions: Session[] = running.flatMap((item, index) => {
    if (item.kind !== 'processing') {
      return []
    }
    const own = {
      attempt_id: item.attempt_id,
      batch_id: batch,
      job_id: item.id,
      stage: item.stage,
      state: 'running',
      selection: null,
      actual_model: null,
      progress: 'responding',
      occupies_lane: true,
      session_state: 'running',
      latest_status: null,
      current: true,
    } as Session
    const cancelled = {
      ...own,
      attempt_id: uuid('8', index),
      state: 'cancelled',
      session_state: 'cancelled',
      current: false,
    } as Session
    return rng.chance(0.2) ? [own, cancelled] : [own]
  })

  return {
    actor_id: uuid('e', 1),
    target_id: uuid('e', 2),
    target_context_id: uuid('e', 3),
    observed_at: '2026-12-11T10:00:00Z',
    work,
    active_sessions: sessions,
    work_truncated: rng.chance(0.15),
    sessions_truncated: rng.chance(0.1),
    paused_batches: [],
    paused_truncated: false,
    batch_steps: [{ batch_id: batch, ...counts, match_work: counts.match }],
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

const noJobs = { research: 'none', images: 'none' } as const

/** What a paused batch's lot can be with no job listed: only the untouched one is not work. */
const PAUSED_LOTS = {
  untouched: { jobs: noJobs, match: 'none' },
  unclaimed: { jobs: { ...noJobs, research: 'queued' }, match: 'settled' },
  searching: { jobs: noJobs, match: 'searching' },
  asked: { jobs: noJobs, match: 'answerable' },
  choosing: { jobs: noJobs, match: 'something_else' },
  sent_back: { jobs: { ...noJobs, research: 'ready', images: 'ready' }, match: 'something_else' },
} satisfies Record<string, Lot>

/** Adds other batches' queued jobs and held slots, then checks what the chip shows and counts. */
function expectOtherWork(
  rng: Random,
  header: HeaderWorkDto,
  reads: Pick<OpenBatchInput, 'attention' | 'countsFromAttention'>,
  context: string,
) {
  const template = header.active_sessions[0]
  const queued = [1, 2, 3].filter(() => rng.chance(0.3))
  const holding = template ? [1, 2, 3].filter(() => rng.chance(0.3)) : []
  const data: HeaderWorkDto = {
    ...header,
    work: [
      ...header.work,
      ...queued.map(
        (n) =>
          ({
            kind: 'processing',
            id: uuid('6', n),
            attempt_id: uuid('5', n),
            batch_id: uuid('7', n),
            stage: 'images',
            state: 'queued',
          }) as Work,
      ),
    ],
    active_sessions: [
      ...header.active_sessions,
      ...holding.map((n) => ({ ...template, batch_id: uuid('7', n), state: 'cancelled' as const })),
    ],
  }

  // Batches the read counts because they are paused, with no job it lists.
  const neighbours = [4, 5, 6].map((n) => ({
    id: uuid('7', n),
    lot: rng.pick(Object.keys(PAUSED_LOTS) as (keyof typeof PAUSED_LOTS)[]),
  }))
  data.batch_steps = [
    ...header.batch_steps!,
    ...neighbours.map(({ id, lot }) => {
      const lots = [PAUSED_LOTS.untouched, PAUSED_LOTS[lot]]
      const counts = countsOf({ lead: 'ready', lots, paused: true, archived: false })
      return { batch_id: id, ...counts, match_work: counts.match }
    }),
  ]

  const isOpen = (item: Work) => item.state !== 'settled_complete' || isUnsettled(item)

  const holders = data.active_sessions
    .filter((session) => session.occupies_lane)
    .map((session) => session.batch_id)

  const entry = (item: Work) => (item.kind === 'import' ? item.id : item.batch_id)

  // What counts as under way: each open import, and one Processing entry per batch with work.
  const open = new Set([
    ...data.work.filter((item) => entry(item) !== batch && isOpen(item)).map(entry),
    ...holders,
    ...neighbours.filter(({ lot }) => lot !== 'untouched').map(({ id }) => id),
  ])
  const view = openBatchView({ ...reads, data, batchId: batch, unavailable: false, fresh: true })
  if (view.listed) {
    open.add(batch)
  }
  expectOneChoice(data, batch, view, open, context)
}

/** The chip's bars and count are its headline's subject's; the open entries are the rest. */
function expectOneChoice(
  data: HeaderWorkDto,
  batchId: string | undefined,
  view: ReturnType<typeof openBatchView>,
  open: ReadonlySet<string>,
  context: string,
) {
  const { summary } = view
  const chip = chipView({ data, batchId, view, fresh: true })
  const where = `${context} chip ${JSON.stringify({ summary, chip })}`
  const run = data.work.find((item) => item.kind === 'import' && item.id === summary.importId)
  const bars = chip.segments.map((step) => step.state)

  expect(chip.subject?.run, where).toBe(run)
  expect(run !== undefined, where).toBe(/^Import/.test(summary.headline))
  if (run) {
    expect(bars, where).toEqual(segmentSteps(run).map((step) => step.state))
  } else if (summary.subject === 'processing') {
    expect(chip.subject?.batchId, where).toBe(summary.batchId)
  } else if (summary.idle) {
    expect(chip.subject, where).toBeUndefined()
  }
  if (!run && batchId && chip.subject?.batchId === batchId) {
    expect(bars, where).toEqual(view.rows.map((row) => row.state))
  }
  expect(chip.running, where).toBe(bars.includes('working'))

  const shown = [
    run?.id ?? chip.subject?.batchId,
    // The headline is the slot, so its holder is shown whichever bars stand beside it.
    ...(summary.heldSlot ? [summary.batchId] : []),
  ]
  expect(chip.more, where).toBe([...open].filter((name) => !shown.includes(name)).length)
}

/** Match work that needs no listed job: a search, a question, a choice, or a researched lot. */
function matchWaits({ match }: BatchCounts) {
  const { examine, research, held, open_questions: asked } = match!
  const searches = [examine, research].some((own) => own.searching > 0 || own.unavailable > 0)
  const choices = held.research.choice > 0 || held.images.choice > 0

  return searches || choices || asked > 0 || research.unsettled > 0
}

/** The same read with no batch open, counted or not: the headline picks its own batch. */
function expectAwayWork(rng: Random, header: HeaderWorkDto, context: string) {
  // Away from a batch the server lists active jobs only; its counts are bounded, so one can be left out.
  const listed = header.work.filter((item) => item.kind === 'import' || item.state !== 'failed')
  const counted = rng.chance(0.5)
  const running = header.active_sessions[0]
  const cancelledOnly = !counted && running && rng.chance(0.3)
  const data: HeaderWorkDto = {
    ...header,
    batch_steps: counted ? header.batch_steps : [],
    work: cancelledOnly ? listed.filter((item) => item.kind === 'import') : listed,
    active_sessions: cancelledOnly ? [{ ...running, state: 'cancelled' }] : header.active_sessions,
  }
  const reading = { data, unavailable: false, fresh: true }
  const view = openBatchView({ ...reading, batchId: undefined, countsFromAttention: false })
  const own = openBatchView({ ...reading, batchId: batch, countsFromAttention: false })
  const jobs = data.work.filter((item) => item.kind === 'processing')
  const open = new Set([
    ...data.work
      .filter(
        (item) =>
          item.kind === 'import' && (item.state !== 'settled_complete' || isUnsettled(item)),
      )
      .map((item) => item.id),
    ...(data.active_sessions.some((session) => session.occupies_lane) ||
    jobs.length > 0 ||
    (counted && matchWaits(own.counts!))
      ? [batch]
      : []),
  ])

  expectOneChoice(data, undefined, view, open, `${context} away`)
}

/** With several batches counted and none open, the most pressing one leads, failures set aside. */
function expectLeader(rng: Random, header: HeaderWorkDto, context: string) {
  const entries = [1, 2, 3].map((n) => {
    const counts = countsOf(server(rng))
    return { batch_id: uuid('7', n), ...counts, match_work: counts.match }
  })
  const data = { ...header, work: [], active_sessions: [], batch_steps: entries }

  // What each batch would lead with alone, had none of its jobs failed.
  const pills = entries.flatMap(({ batch_id: id, steps, ...entry }) => {
    const calm = Object.fromEntries(
      Object.entries(steps).map(([stage, own]) => [stage, { ...own, failed: 0 }]),
    ) as typeof steps
    const jobs = Object.values(steps).some((own) => own.running + own.waiting + own.queued > 0)
    if (!jobs && !matchWaits({ steps, ...entry })) {
      return []
    }
    const alone = { ...data, batch_steps: [{ ...entry, batch_id: id, steps: calm }] }
    const read = { data: alone, batchId: id, unavailable: false, fresh: true }
    return [openBatchView({ ...read, countsFromAttention: false }).pill]
  })
  const expected = (['waiting_for_you', 'working', 'queued', 'paused'] as const).find((state) =>
    pills.includes(state),
  )

  const view = openBatchView({
    data,
    batchId: undefined,
    countsFromAttention: false,
    unavailable: false,
    fresh: true,
  })
  const where = `${context} leader ${JSON.stringify({ pills, entries })}`
  expect(view.summary.state, where).toBe(expected)
  const chip = chipView({ data, batchId: undefined, view, fresh: true })
  if (expected) {
    expect(
      chip.segments.map((step) => step.state),
      where,
    ).toContain(expected)
  }
}

const isUnsettled = (item: Work) => item.kind === 'import' && item.round_need !== undefined

describe('openBatchView over two reads in either order', () => {
  it('derives the pill, spinner, headline state and idle from the one set of counts it shows', () => {
    for (let seed = 1; seed <= 1000; seed += 1) {
      const rng = random(seed)
      // Two server states seen at different times: the header read's, and the attention read's.
      const header = headerRead(rng, server(rng))
      const attention = attentionRead(countsOf(server(rng)))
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
      expectOtherWork(rng, header, { attention, countsFromAttention }, context)
      expectAwayWork(rng, header, context)
      expectLeader(rng, header, context)

      if (!fresh) {
        expect([view.summary.state, view.summary.idle], context).toEqual([undefined, false])
        continue
      }
      const imports = header.work
        .filter((item) => item.kind === 'import')
        .map((item) => (isUnsettled(item) ? 'waiting_for_you' : workState(item.state)))
      const laneHeld = header.active_sessions.some((session) => session.occupies_lane)
      const states = [
        ...activeRows,
        ...imports
          .filter((state) => ACTIVE.includes(state))
          // An import at work leads what another failed.
          .filter((state) => state !== 'failed' || !imports.includes('working')),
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
      // A counted headline names its working row; sessions, which can outlast or miss a turn, give
      // no agent count.
      expect(view.summary.headline, context).not.toMatch(/^\d+\+? agents? working/)
    }
  })
})
