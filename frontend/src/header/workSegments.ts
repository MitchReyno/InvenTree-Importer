import type {
  BatchAttentionDto,
  HeaderWorkDto,
  MatchWorkDto,
  ProcessingJobDto,
  SessionContinuationDto,
  SessionStateDto,
} from '@invimport/contracts'
import { WORK_STATE, type ProgressStep, type WorkState } from '#/components/ui'

type WorkItem = HeaderWorkDto['work'][number]
type Session = HeaderWorkDto['active_sessions'][number]

/** The Processing stages, in plan order. */
export const PLANNED = ['examine', 'research', 'images', 'inventory'] as const

export type Stage = (typeof PLANNED)[number]

/** A Match batch's stages: its Match work shows within Examine and Research, so no fourth row. */
export const MATCH_PLANNED = ['examine', 'research', 'images'] as const

/** Reading and Identifying are the Examine step on the redesigned Processing tab. */
export const PLANNED_STEP: Record<string, Stage> = {
  reading: 'examine',
  identifying: 'examine',
  examine: 'examine',
  research: 'research',
  images: 'images',
  inventory: 'inventory',
}

/** One stage's counted work; the header and attention reads count the same fields. */
export type StageCounts = BatchAttentionDto['processing']['steps']['examine']

/** One stage's share of a Match batch's Match work. */
export type MatchStageCounts = MatchWorkDto['examine']

/**
 * A counted batch: its live lots, whether it is paused, each stage's work and, for a Match batch,
 * its Match work.
 */
export type BatchCounts = {
  paused: boolean
  lots: number
  steps: Record<Stage, StageCounts>
  match?: MatchWorkDto
}

/**
 * A batch's stages in plan order: three for a Match batch, else the four with Inventory. Counts
 * say which it is; an uncounted batch goes by the header's list of Match batches.
 */
export function batchStages(counts: BatchCounts | undefined, matchBatch = false): readonly Stage[] {
  return counts?.match || (!counts && matchBatch) ? MATCH_PLANNED : PLANNED
}

/** Whether the header read lists a batch as going through Match. */
export function isMatchBatch(data: HeaderWorkDto | undefined, batch: string | undefined) {
  return !!batch && (data?.match_batches?.includes(batch) ?? false)
}

/** The Match work a stage owns, for a Match batch's Examine and Research. */
function ownMatch(stage: Stage, counts: BatchCounts | undefined): MatchStageCounts | undefined {
  if (!counts?.match || (stage !== 'examine' && stage !== 'research')) {
    return undefined
  }

  return counts.match[stage]
}

/** What Match adds to one stage's state: the work it owns, and the lots it holds the stage for. */
export type StageMatch = {
  own?: MatchStageCounts
  held: MatchWorkDto['held']['research']
  /** The batch is archived: Match requests no search and takes no answer until Resume. */
  archived: boolean
}

function stageMatch(stage: Stage, counts: BatchCounts | undefined): StageMatch | undefined {
  if (!counts?.match) {
    return undefined
  }
  const held =
    stage === 'research' || stage === 'images' ? counts.match.held[stage] : { choice: 0, other: 0 }

  return { own: ownMatch(stage, counts), held, archived: counts.match.archived_batch === true }
}

/** Whether a Match batch has any Match work for its rows to show. */
export function hasMatchWork(counts: Pick<BatchCounts, 'match'> | undefined) {
  const match = counts?.match
  if (!match) {
    return false
  }
  const own = [match.examine, match.research].some(
    (stage) => stage.questions + stage.searching + stage.unavailable + stage.unsettled > 0,
  )
  const held = [match.held.research, match.held.images].some(
    (stage) => stage.choice + stage.other > 0,
  )

  return own || held
}

export function capitalised(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

/** Every retained state a job, session, import run or import step can be in. */
export type RetainedState =
  | WorkItem['state']
  | WorkItem['steps'][number]['state']
  | NonNullable<ProcessingJobDto['session_state']>

const RETAINED: Record<RetainedState, WorkState> = {
  queued: 'queued',
  running: 'working',
  waiting_for_user: 'waiting_for_you',
  waiting_input: 'waiting_for_you',
  // Signing in is the operator's to do.
  waiting_for_login: 'waiting_for_you',
  waiting_for_capacity: 'queued',
  // A lot waiting for a session to take it.
  unclaimed: 'queued',
  ready: 'done',
  finished: 'done',
  confirmed: 'done',
  settled_complete: 'done',
  failed: 'failed',
  // A message or a fresh session continues it, and only the operator can give either.
  interrupted: 'waiting_for_you',
  resume_unavailable: 'failed',
  settled_incomplete: 'failed',
  recovery_required: 'failed',
  // A replaced attempt's work runs again once its subject is settled.
  superseded: 'queued',
  // Stopped by the operator: nothing is done and nothing runs until it is started again.
  cancelled: 'not_started',
  cancelling: 'working',
  stopping: 'working',
  not_requested: 'not_started',
  none: 'not_started',
  // An import step whose effect is uncertain needs the operator to check it.
  unknown: 'waiting_for_you',
  mixed: 'waiting_for_you',
}

/**
 * The one mapping from retained states to the shared state words. A job still holding its slot is
 * working whatever its logical state; queued work in a paused batch is paused, while a turn still
 * running is still working.
 */
export function workState(
  state: RetainedState,
  context: { occupiesLane?: boolean; paused?: boolean } = {},
): WorkState {
  const own = RETAINED[state]
  if (context.occupiesLane) {
    return 'working'
  }

  return context.paused && own === 'queued' ? 'paused' : own
}

/** A pill's state, and its own word where the shared one would say less. */
export type WorkPill = { state: WorkState; label?: string }

/**
 * A job's or attempt's state with its session's taken into account: an interrupted attempt whose
 * session can't resume has failed, while one a message or a fresh session continues waits for the
 * operator. Every surface that classifies a job by its state reads it through this.
 */
export function sessionAwareState(
  state: RetainedState,
  sessionState: SessionStateDto | null | undefined,
): RetainedState {
  return state === 'interrupted' && sessionState === 'resume_unavailable' ? sessionState : state
}

/** An attempt's or session's pill; an interrupted one says so in its own word. */
export function workPill(
  state: RetainedState,
  sessionState: SessionStateDto | null = null,
  context: { occupiesLane?: boolean; paused?: boolean } = {},
): WorkPill {
  const own = sessionAwareState(state, sessionState)

  return own === 'interrupted'
    ? { state: workState(own, context), label: 'Interrupted' }
    : { state: workState(own, context) }
}

/** A session that won't continue, in its headers' words. */
const CONTINUATION_WORDS: Record<'replaced' | 'history', WorkPill> = {
  replaced: { state: 'not_started', label: 'Replaced' },
  history: { state: 'not_started', label: 'Ended' },
}

/** Words for states the shared work states would misname in a session's own header. */
const OWN_WORDS: Partial<Record<string, string>> = {
  cancelled: 'Cancelled',
  cancelling: 'Cancelling',
  superseded: 'Replaced',
}

/**
 * The pill for one attempt in its session's headers, the page's and the drawer's: its work state,
 * in the session's own words where they differ, so a replaced attempt reads Replaced.
 */
export function attemptPill(attempt: {
  state: ProcessingJobDto['state']
  session_state: SessionStateDto | null
  continuation?: SessionContinuationDto
}): WorkPill {
  // A session kept as history reads so; a superseded attempt already says Replaced.
  const action = attempt.continuation?.action
  if (action === 'replaced' || (action === 'history' && attempt.state !== 'superseded')) {
    return CONTINUATION_WORDS[action]
  }
  const own = attempt.session_state === 'cancelling' ? 'cancelling' : attempt.state
  const pill = workPill(own, attempt.session_state)
  return { state: pill.state, label: OWN_WORDS[own] ?? pill.label }
}

const PRESSING: WorkState[] = [
  'failed',
  'waiting_for_you',
  'working',
  'paused',
  'queued',
  'not_started',
  'done',
]

/** The state that most needs saying: failures, then the operator, then work under way. */
export function mostPressing(states: WorkState[]): WorkState | undefined {
  return PRESSING.find((state) => states.includes(state))
}

/** A Processing job's state, counting a held slot as working. */
export function jobState(item: WorkItem): WorkState {
  // A parked job waits for Match or its group's continuation, not for the operator.
  if (item.kind === 'processing' && item.parked) {
    return 'queued'
  }
  // An interrupted session that can't resume has failed, as the counts read it.
  if (item.kind === 'processing' && item.resume_unavailable) {
    return 'failed'
  }

  return workState(item.state, { occupiesLane: item.kind === 'processing' && item.occupies_lane })
}

/** Whether a job holds its slot although its logical state has stopped working. */
export function slotHeld(item: WorkItem) {
  return item.kind === 'processing' && item.occupies_lane && workState(item.state) !== 'working'
}

function plural(count: number, noun: string) {
  return `${count} ${count === 1 ? noun : `${noun}s`}`
}

function stepName(step: WorkItem['steps'][number]) {
  return 'stage' in step ? step.stage : step.name
}

/** An import run's own steps, in the shared state words. */
export function segmentSteps(item: WorkItem): ProgressStep[] {
  return item.steps.map((step) => ({
    label: capitalised(stepName(step)),
    state: workState(step.state),
  }))
}

/** The Processing stage a retained stage belongs to, if any. */
export function stageOf(stage: string): Stage | undefined {
  return PLANNED_STEP[stage]
}

/** A batch's step counts: the open batch's attention read, else the header read's own count. */
export function batchStepCounts(
  data: HeaderWorkDto | undefined,
  batch: string | undefined,
  attention: BatchAttentionDto | undefined,
): BatchCounts | undefined {
  if (!batch) {
    return undefined
  }
  if (attention?.batch_id === batch) {
    const { paused, lots, steps, match_work: match } = attention.processing
    return { paused, lots, steps, ...(match ? { match } : {}) }
  }

  const entry = data?.batch_steps?.find((candidate) => candidate.batch_id === batch)
  if (!entry) {
    return undefined
  }

  return {
    paused: entry.paused,
    lots: entry.lots,
    steps: entry.steps,
    ...(entry.match_work ? { match: entry.match_work } : {}),
  }
}

/**
 * Whether a batch is paused. Counted rows take it from the read their counts came from, so a row's
 * state and its pause agree; otherwise the polled header read, which lists every scoped paused
 * batch, decides.
 */
export function batchPaused(
  data: HeaderWorkDto | undefined,
  batch: string | undefined,
  counts: BatchCounts | undefined,
) {
  if (!batch) {
    return false
  }
  if (counts) {
    return counts.paused
  }

  return data?.paused_batches.some((entry) => entry.batch_id === batch) ?? false
}

/**
 * Examine is done once its lead job is ready and, for a Match batch, every lot's Match has settled;
 * a lot stage once every live lot is ready there.
 */
function stageDone(stage: Stage, counts: StageCounts, lots: number, match?: StageMatch) {
  if (stage === 'examine') {
    const leadReady = counts.jobs > 0 && counts.ready >= counts.jobs
    return leadReady && (match?.own?.unsettled ?? 0) === 0
  }

  return lots > 0 && counts.ready_lots >= lots
}

/**
 * Why a counted stage shows its state. One cause decides the row's state, pill, reason and link
 * together, so they never disagree.
 */
export type StageCause =
  | 'failed'
  | 'agent_running'
  | 'match_question'
  | 'match_unavailable'
  | 'match_searching'
  | 'match_archived'
  | 'paused'
  | 'agent_waiting'
  | 'match_held_choice'
  | 'match_held'
  | 'match_question_waiting'
  | 'agent_queued'
  | 'done'
  | 'match_unsettled'
  | 'not_started'

/** The causes an agent session stands behind, whose status line can explain the row. */
const AGENT_CAUSES = new Set<StageCause>([
  'failed',
  'agent_running',
  'agent_waiting',
  'agent_queued',
])

const CAUSE_STATE: Record<StageCause, WorkState> = {
  failed: 'failed',
  agent_running: 'working',
  match_question: 'waiting_for_you',
  match_unavailable: 'waiting_for_you',
  match_searching: 'working',
  match_archived: 'waiting_for_you',
  paused: 'paused',
  agent_waiting: 'waiting_for_you',
  match_held_choice: 'queued',
  match_held: 'queued',
  match_question_waiting: 'queued',
  agent_queued: 'queued',
  done: 'done',
  match_unsettled: 'queued',
  not_started: 'not_started',
}

/**
 * A counted stage's cause, most pressing first. A turn already running finishes even in a paused
 * batch, so it outranks the pause; pausing stops agents, not Match, so Match's questions, failed
 * searches and searches do too. The jobs Match holds are themselves queued, so a hold outranks
 * queued agent work. A stage with no jobs yet is never done.
 */
function stageCause(
  stage: Stage,
  counts: StageCounts,
  lots: number,
  paused: boolean,
  match?: StageMatch,
): StageCause {
  const done = stageDone(stage, counts, lots, match)
  const own = match?.own
  const ordered: [StageCause, boolean][] = [
    ['failed', counts.failed > 0],
    ['agent_running', counts.running > 0],
    ['match_question', (own?.questions ?? 0) > 0],
    ['match_unavailable', (own?.unavailable ?? 0) > 0],
    ['match_searching', (own?.searching ?? 0) > 0],
    // An archived batch's lots still to be matched wait for its Resume, not for a hold to clear.
    ['match_archived', !!match?.archived && (own?.unsettled ?? 0) > 0],
    ['paused', paused && !done],
    ['agent_waiting', counts.waiting > 0 || counts.questions > 0],
    ['match_held_choice', (match?.held.choice ?? 0) > 0],
    ['match_held', (match?.held.other ?? 0) > 0],
    ['match_question_waiting', (own?.waiting_questions ?? 0) > 0],
    ['agent_queued', counts.queued > 0],
    // A finished stage whose lot was rebound waits for Match again before it is done.
    ['match_unsettled', (own?.unsettled ?? 0) > 0],
    ['done', done],
  ]

  return ordered.find(([, applies]) => applies)?.[0] ?? 'not_started'
}

/** An uncounted stage reads its retained jobs' states, so it is never drawn as not started. */
function retainedState(states: readonly RetainedState[], paused: boolean): WorkState {
  const own = states.map((state) => workState(state))
  const done = own.length > 0 && own.every((state) => state === 'done')
  for (const state of ['failed', 'working'] as const) {
    if (own.includes(state)) {
      return state
    }
  }
  if (paused && !done) {
    return 'paused'
  }
  for (const state of ['waiting_for_you', 'queued'] as const) {
    if (own.includes(state)) {
      return state
    }
  }

  return done ? 'done' : 'not_started'
}

/** A stage's segment, with the cause behind its state when the read counts it. */
export type StageStep = ProgressStep & { cause?: StageCause }

/** One stage's state and ready share, from its counts when the read has them. */
export function stageSegment(
  stage: Stage,
  counts: StageCounts | undefined,
  lots: number | undefined,
  paused: boolean,
  retained: readonly RetainedState[] = [],
  match?: StageMatch,
): StageStep {
  const label = capitalised(stage)
  if (!counts || lots === undefined) {
    return { label, state: retainedState(retained, paused) }
  }

  const cause = stageCause(stage, counts, lots, paused, match)
  const fraction = stageFraction(stage, counts, lots, match)
  return {
    label,
    state: CAUSE_STATE[cause],
    cause,
    ...(fraction === undefined ? {} : { fraction }),
  }
}

/**
 * A lot stage fills to its share of the batch's live lots. Examine fills by its lead job's state,
 * except in a Match batch, where it fills to the lots past it: those whose Match has settled.
 */
function stageFraction(stage: Stage, counts: StageCounts, lots: number, match?: StageMatch) {
  if (lots === 0) {
    return undefined
  }
  if (stage !== 'examine') {
    return counts.ready_lots / lots
  }
  if (!match?.own) {
    return undefined
  }

  return (lots - match.own.unsettled) / lots
}

/**
 * A batch's Processing stages in plan order, from its counts where a read counts them, else from
 * the states of its retained jobs.
 */
export function processingSegments(
  items: WorkItem[],
  counts: BatchCounts | undefined,
  paused: boolean,
  sessions: readonly Session[] = [],
  /** An uncounted batch the header lists as going through Match. */
  matchBatch = false,
): StageStep[] {
  // Each step reads as its job does: parked as queued, an unresumable interruption as failed.
  const retained = items.flatMap((item) =>
    item.kind === 'processing'
      ? item.steps.map((step) => {
          if (item.parked && step.state === 'waiting_for_user') {
            return { ...step, state: 'queued' as const }
          }
          return item.resume_unavailable && step.state === 'interrupted'
            ? { ...step, state: 'failed' as const }
            : step
        })
      : [],
  )
  // A session whose job was cut from the bounded work list still says what its stage is doing.
  const listed = new Set(
    items.flatMap((item) => (item.kind === 'processing' ? [item.attempt_id] : [])),
  )
  const unlisted = sessions.filter((session) => session.current && !listed.has(session.attempt_id))
  return batchStages(counts, matchBatch).map((stage) => {
    const states: RetainedState[] = [
      ...retained
        .filter((own) => 'stage' in own && stageOf(own.stage) === stage)
        .map((own) => own.state),
      ...unlisted
        .filter((session) => stageOf(session.stage) === stage)
        .map((session) => session.state),
    ]
    return stageSegment(
      stage,
      counts?.steps[stage],
      counts?.lots,
      paused,
      states,
      stageMatch(stage, counts),
    )
  })
}

/** "Research: 7 of 12" for the first stage counted as working. */
export function processingProgress(counts: BatchCounts | undefined) {
  for (const stage of PLANNED) {
    const own = counts?.steps[stage]
    if (!counts || !own || own.running === 0) {
      continue
    }
    if (stage !== 'examine' && counts.lots > 0) {
      return `${capitalised(stage)}: ${own.ready_lots} of ${counts.lots}`
    }
    if (own.jobs > 0) {
      return `${capitalised(stage)}: ${own.ready} of ${own.jobs}`
    }
  }

  return ''
}

/** A stage row's count: "12 lots formed · 2 questions" for Examine, "7 of 12 lots" after it. */
export function stageCountText(stage: Stage, counts: BatchCounts | undefined) {
  const own = counts?.steps[stage]
  if (!counts || !own) {
    return ''
  }
  if (stage !== 'examine') {
    return `${own.ready_lots} of ${plural(counts.lots, 'lot')}`
  }

  const formed = `${plural(counts.lots, 'lot')} formed`
  const questions = own.questions + (ownMatch(stage, counts)?.questions ?? 0)
  return questions > 0 ? `${formed} · ${plural(questions, 'question')}` : formed
}

/** How many of a stage's lots the app is searching InvenTree for, for its pill. */
export function stageSearching(stage: Stage, counts: BatchCounts | undefined) {
  return ownMatch(stage, counts)?.searching ?? 0
}

/** The questions a batch's heading counts: its agents' and, for a Match batch, Match's. */
/** Every open question, agents' and Match's, for the batch heading's count. */
export function batchQuestions(counts: BatchCounts) {
  const agents = PLANNED.reduce((total, stage) => total + counts.steps[stage].questions, 0)
  return agents + (counts.match?.open_questions ?? 0)
}

const ACTIVE: ReadonlySet<WorkState> = new Set([
  'failed',
  'waiting_for_you',
  'working',
  'paused',
  'queued',
])

/**
 * A counted batch's pill state: its most pressing active row, so the pill and rows share one
 * cause. A batch with no active row reads its listed jobs.
 */
/**
 * A counted batch's most pressing active row, from the same causes as its rows: a pause, Match
 * and jobs the work list leaves out (queued for a group claim) included.
 */
export function countedStageWork(counts: BatchCounts | undefined, items: WorkItem[] = []) {
  if (!counts) {
    return undefined
  }
  const rows = processingSegments(items, counts, counts.paused)
  for (const state of PRESSING) {
    const row = ACTIVE.has(state) ? rows.find((candidate) => candidate.state === state) : undefined
    if (row) {
      return { label: row.label, state }
    }
  }

  return undefined
}

/** Whether a counted batch has work to show: Match's or its stages' jobs. */
export function hasCountedWork(counts: BatchCounts | undefined) {
  return hasMatchWork(counts) || countedStageWork(counts) !== undefined
}

/** Whether a counted batch has a row with work to show, so its heading carries a pill. */
export function hasActiveRow(rows: readonly ProgressStep[]) {
  return rows.some((row) => ACTIVE.has(row.state))
}

export function countedBatchState(rows: readonly ProgressStep[], jobs: WorkItem[]): WorkState {
  return (
    mostPressing(rows.map((row) => row.state).filter((state) => ACTIVE.has(state))) ??
    batchState(jobs)
  )
}

/**
 * A stage row's pill word: "2 working" where the read counts who is working, else "Searching 3"
 * while the app searches InvenTree for the stage's lots.
 */
export function stagePillWord(
  shown: StageStep | WorkState,
  counts: StageCounts | undefined,
  searching = 0,
) {
  const { state, cause } = asStep(shown)
  if (cause === 'match_searching') {
    return `Searching ${searching}`
  }
  if (state === 'working' && counts && counts.running > 0) {
    return `${counts.running} working`
  }

  return WORK_STATE[state].word
}

/** A bare state is a step whose cause the caller doesn't know, as for an uncounted stage. */
function asStep(shown: StageStep | WorkState): Pick<StageStep, 'state' | 'cause'> {
  return typeof shown === 'string' ? { state: shown } : shown
}

const ENDED_ATTEMPTS = new Set(['cancelled', 'superseded'])

/**
 * A stage's newest agent status line, from its current, uncancelled attempts in the header's
 * bounded active-session list. A cancelled attempt still holding a slot never supplies it.
 */
export function stageStatus(stage: Stage, sessions: readonly Session[], shown?: StageStep) {
  // A finished row gives its reason: a listed session's line may predate the counts.
  if (shown?.state === 'done') {
    return undefined
  }
  const cause = shown?.cause
  // A counted row shows only the line of a session behind its cause; Match, a pause or a hold
  // give their own reason.
  if (cause && !AGENT_CAUSES.has(cause)) {
    return undefined
  }
  return sessions
    .filter(
      (session) =>
        stageOf(session.stage) === stage &&
        session.current &&
        !ENDED_ATTEMPTS.has(session.state) &&
        (!cause ||
          workState(session.state as RetainedState, {
            occupiesLane: session.occupies_lane,
          }) === CAUSE_STATE[cause]),
    )
    .map((session) => session.latest_status)
    .filter((status) => status !== null)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]
}

/**
 * What a stage waits on before it can start, or undefined when the counts can't say. Batch totals
 * can't tell which lot a queued Inventory job is for, so Inventory waits on Research and Images
 * only while one of them has no ready lot at all.
 */
function waitsOn(stage: Stage, counts: BatchCounts | undefined) {
  if (stage === 'examine' || !counts) {
    return undefined
  }
  if (counts.lots === 0) {
    return 'Starts when Examine forms lots'
  }
  const noLotPastBoth =
    counts.steps.research.ready_lots === 0 || counts.steps.images.ready_lots === 0
  if (stage === 'inventory' && noLotPastBoth) {
    return 'Starts when Research and Images finish a lot'
  }

  return undefined
}

/** Match's reason for a row whose cause is Match's, else undefined. */
function matchReason(stage: Stage, cause: StageCause | undefined, counts: BatchCounts | undefined) {
  const match = stageMatch(stage, counts)
  const own = match?.own
  switch (cause) {
    case 'match_question':
      // The answer command refuses in an archived batch, so the choice waits for its Resume.
      if (own && counts?.match?.archived_batch) {
        return `Resume archived batch to choose a match for ${plural(own.questions, 'lot')}`
      }
      return (
        own &&
        `${plural(own.questions, 'lot')} need${own.questions === 1 ? 's' : ''} you to choose a match`
      )
    case 'match_unavailable':
      // Check again is refused in an archived batch, so the retry waits for its Resume.
      if (own && counts?.match?.archived_batch) {
        return `Resume archived batch to search InvenTree again for ${plural(own.unavailable, 'lot')}`
      }
      return own && `InvenTree couldn’t be searched for ${plural(own.unavailable, 'lot')}`
    case 'match_searching':
      return own && `Searching InvenTree for ${plural(own.searching, 'lot')}`
    case 'match_held_choice':
      return match && `${plural(match.held.choice, 'lot')} held for a match choice`
    case 'match_held':
      return match && `${plural(match.held.other, 'lot')} waiting for Match`
    case 'match_question_waiting':
      return (
        own &&
        `${plural(own.waiting_questions, 'match question')} wait${own.waiting_questions === 1 ? 's' : ''} for Match to search again`
      )
    case 'match_archived':
      return own && `Resume archived batch to match ${plural(own.unsettled, 'lot')}`
    case 'match_unsettled':
      return own && `${plural(own.unsettled, 'lot')} still to be matched`
    case 'failed':
    case 'agent_running':
    case 'paused':
    case 'agent_waiting':
    case 'agent_queued':
    case 'done':
    case 'not_started':
    case undefined:
      return undefined
  }
}

/** Whether Match decides a row: its cause is Match's. */
function matchDecides(cause: StageCause | undefined) {
  return cause?.startsWith('match_') ?? false
}

/** The step a stage row opens: Processing › Match when Match decides it, else its own. */
export function stageLinkStep(stage: Stage, shown: StageStep | WorkState): Stage | 'match' {
  return matchDecides(asStep(shown).cause) ? 'match' : stage
}

/** A stage row's plain reason, shown when no listed agent session gives it a status line. */
export function stageReason(
  stage: Stage,
  shown: StageStep | WorkState,
  counts: BatchCounts | undefined,
) {
  const { state, cause } = asStep(shown)
  const own = counts?.steps[stage]
  const match = matchDecides(cause) ? matchReason(stage, cause, counts) : undefined
  if (match) {
    return match
  }
  switch (state) {
    case 'failed':
      return own && own.failed > 1
        ? `${own.failed} attempts failed; open the step to see why`
        : 'An attempt failed; open the step to see why'
    case 'working':
      return 'An agent is working on this step'
    case 'paused':
      return counts && own && stage !== 'examine'
        ? `Paused at ${own.ready_lots} of ${plural(counts.lots, 'lot')}`
        : 'Paused until you resume'
    case 'waiting_for_you':
      return own && own.questions > 0
        ? `${plural(own.questions, 'question')} waiting for your answer`
        : 'Waiting for you'
    case 'queued':
      return waitsOn(stage, counts) ?? 'Waiting to start'
    case 'done':
      return stage === 'examine' ? 'Examine finished' : 'Every lot is done'
    case 'not_started':
      return waitsOn(stage, counts) ?? 'Not started yet'
  }
}

const SETTLED = ['ready', 'confirmed', 'finished', 'cancelled', 'superseded', 'settled_complete']

/** A batch's Processing jobs read as one entry; each import run is its own. */
export function jobGroup(item: WorkItem) {
  return item.kind === 'processing' ? `processing:${item.batch_id}` : `import:${item.id}`
}

/** Other entries still under way, apart from the one the indicator names. */
export function otherOpenJobs(work: WorkItem[], named: WorkItem | undefined) {
  // A job still holding its slot is under way, whatever its logical state.
  const open = work
    .filter(
      (item) => !SETTLED.includes(item.state) || (item.kind === 'processing' && item.occupies_lane),
    )
    .map(jobGroup)
  const others = new Set(open.filter((group) => !named || group !== jobGroup(named)))
  return others.size
}

/** A batch's Processing entry takes the most pressing of its jobs' states. */
export function batchState(jobs: WorkItem[]): WorkState {
  return mostPressing(jobs.map(jobState)) ?? 'queued'
}
