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
export const PLANNED = ['examine', 'research', 'images'] as const

export type Stage = (typeof PLANNED)[number]

/** The Processing step each job stage counts under. */
export const PLANNED_STEP: Record<string, Stage> = {
  examine: 'examine',
  research: 'research',
  images: 'images',
}

/** One stage's counted work; the header and attention reads count the same fields. */
export type StageCounts = BatchAttentionDto['processing']['steps']['examine']

/** One stage's share of the batch's Match work. */
export type MatchStageCounts = MatchWorkDto['examine']

/**
 * A counted batch: its live lots, whether it is paused, each stage's work and its Match work.
 */
export type BatchCounts = {
  paused: boolean
  /** The batch is archived, so Resume waits for it to be restored. */
  archived?: true
  lots: number
  steps: Record<Stage, StageCounts>
  match?: MatchWorkDto
}

/** The Match work a stage owns: only Examine and Research own any. */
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
  session_state?: SessionStateDto | null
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

/** An approved import nobody has queued: it starts only when the operator asks. */
const neverQueued = (item: WorkItem) =>
  item.kind === 'import' &&
  item.state === 'queued' &&
  item.steps.some((step) => stepName(step) === 'dispatch' && step.state === 'not_requested')

/**
 * An import with nothing left to recover that left changes unmade, which the operator settles on
 * Added. It worked otherwise, so it hasn't failed, and a check queued since settles none of them.
 */
export const leftUnmade = (item: WorkItem) =>
  item.kind === 'import' && item.round_need === 'not_made'

/** Whether an import needs the operator, whatever its state. */
const isAsking = (item: WorkItem) =>
  neverQueued(item) || (item.kind === 'import' && item.round_need !== undefined)

/** An import's state: one that needs the operator never reads as queued, at work or done. */
function importState(item: WorkItem & { kind: 'import' }): WorkState {
  const state = workState(item.state)
  const hasFailed = state === 'failed' && !leftUnmade(item)

  return isAsking(item) && !hasFailed ? 'waiting_for_you' : state
}

/** A job's or an import's state, whatever slot its session holds. */
export function jobState(item: WorkItem): WorkState {
  if (item.kind === 'import') {
    return importState(item)
  }
  // A parked job waits for Match or its group's continuation, not for the operator.
  if (item.parked) {
    return 'queued'
  }
  // An interrupted session that can't resume has failed, as the counts read it.
  if (item.resume_unavailable) {
    return 'failed'
  }

  return workState(item.state)
}

function plural(count: number, noun: string) {
  return `${count} ${count === 1 ? noun : `${noun}s`}`
}

function stepName(step: WorkItem['steps'][number]) {
  return 'stage' in step ? step.stage : step.name
}

/**
 * An import run's own steps, in the shared state words. While the runner works on an unfinished
 * run, its inventory step is working too: what isn't known yet may still be answered. No step waits
 * for the operator when the run doesn't: what is left then is the runner's.
 */
export function segmentSteps(item: WorkItem): ProgressStep[] {
  const dispatched = item.steps.some(
    (step) => stepName(step) === 'dispatch' && step.state === 'running',
  )
  const working = dispatched && item.state !== 'settled_complete'
  const isForOperator = ['waiting_for_you', 'failed'].includes(jobState(item))

  const own = (name: string, retained: RetainedState) => {
    if (name === 'dispatch' && neverQueued(item)) {
      return 'waiting_for_you'
    }
    if (name === 'inventory' && working) {
      return 'working'
    }
    const state = workState(retained)
    return state === 'waiting_for_you' && !isForOperator ? 'queued' : state
  }

  return item.steps.map((step) => ({
    label: capitalised(stepName(step)),
    state: own(stepName(step), step.state),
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
    return countsOf(attention.processing)
  }

  const entry = data?.batch_steps.find((candidate) => candidate.batch_id === batch)
  if (!entry) {
    return undefined
  }

  return countsOf(entry)
}

type CountedRead = Pick<
  BatchAttentionDto['processing'],
  'paused' | 'batch_archived' | 'lots' | 'steps' | 'match_work'
>

/** The counts both reads give a batch, by the same fields. */
function countsOf(read: CountedRead): BatchCounts {
  const { paused, batch_archived: archived, lots, steps, match_work: match } = read
  return { paused, lots, steps, ...(archived ? { archived } : {}), ...(match ? { match } : {}) }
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
 * Examine is done once its lead job is ready and every lot's Match has settled;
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
 * A lot stage fills to its share of the batch's live lots, and Examine to the lots past it: those
 * whose Match has settled.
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
  return PLANNED.map((stage) => {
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

/** Whether a counted batch has a row with work to show, so its heading carries a pill. */
export function hasActiveRow(rows: readonly ProgressStep[]) {
  return rows.some((row) => ACTIVE.has(row.state))
}

/**
 * The counts with failures set aside, for the chip outside a batch, which claims nothing about
 * them: a stage's wait or turn then shows instead of the failed job beside it.
 */
export function withoutFailures(counts: BatchCounts): BatchCounts {
  const set = (stage: Stage) => ({ ...counts.steps[stage], failed: 0 })

  return {
    ...counts,
    steps: {
      examine: set('examine'),
      research: set('research'),
      images: set('images'),
    },
  }
}

/**
 * Whether a batch's counts have work running or waiting. A pause is not work, and neither is a lot
 * no one has started: Match counts it as unsettled under Examine, as it does some lots that wait.
 */
export function hasWorkUnderWay(steps: BatchCounts['steps'], match: MatchWorkDto | undefined) {
  const jobs = Object.values(steps).some(
    (step) => step.running + step.waiting + step.queued + step.questions > 0,
  )
  return jobs || (match !== undefined && matchWaits(match))
}

/** A search, a question or choice for the operator, or a researched lot back with Match. */
function matchWaits({ examine, research, held, open_questions: asked }: MatchWorkDto) {
  const searches = [examine, research].some((own) => own.searching + own.unavailable > 0)
  const choices = held.research.choice + held.images.choice

  return searches || asked + choices + research.unsettled > 0
}

/**
 * A counted batch's pill state: its most pressing active row, so the pill and rows share one
 * cause. A batch with no active row reads its listed jobs.
 */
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

/** What a stage waits on before it can start, or undefined when the counts can't say. */
function waitsOn(stage: Stage, counts: BatchCounts | undefined) {
  return stage !== 'examine' && counts?.lots === 0 ? 'Starts when Examine forms lots' : undefined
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
      // A lot can fail before any session takes it, so this counts lots, not attempts.
      return own && own.failed > 0 && stage !== 'examine'
        ? `${plural(own.failed, 'lot')} failed; open the step to see why`
        : 'This step failed; open it to see why'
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
  return item.kind === 'processing' ? processingGroup(item.batch_id) : `import:${item.id}`
}

export function processingGroup(batchId: string) {
  return `processing:${batchId}`
}

/** The entries with a listed job still under way, or a finished import that needs the operator. */
export function openGroups(work: WorkItem[]) {
  return work.filter((item) => !SETTLED.includes(item.state) || isAsking(item)).map(jobGroup)
}

/** A batch's Processing entry takes the most pressing of its jobs' states. */
export function batchState(jobs: WorkItem[]): WorkState {
  return mostPressing(jobs.map(jobState)) ?? 'queued'
}
