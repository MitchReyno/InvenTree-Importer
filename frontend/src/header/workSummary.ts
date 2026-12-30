import type { HeaderWorkDto, MatchWorkDto } from '@invimport/contracts'
import type { WorkState } from '#/components/ui'
import {
  type BatchCounts,
  batchPaused,
  batchStepCounts,
  capitalised,
  hasWorkUnderWay,
  jobState,
  leftUnmade,
  PLANNED,
  PLANNED_STEP,
  processingSegments,
  type Stage,
  type StageCause,
  type StageStep,
  withoutFailures,
  workState,
} from './workSegments'

type WorkItem = HeaderWorkDto['work'][number]
type Session = HeaderWorkDto['active_sessions'][number]

/** The masthead's one-line workflow summary and the state its glyph shows. */
export type WorkSummary = {
  headline: string
  /** What follows the headline, such as the waiting count after a failure. */
  detail?: string
  /** The headline's step and count alone ("Research · 1"), for the phone pill beside its glyph. */
  short?: string
  /** Absent while the read cannot say, and for a proven idle batch. */
  state?: WorkState
  /** Only a fresh, complete read with nothing working, waiting or failed and no lane held. */
  idle: boolean
  /** The batch the headline is about, so what is shown beside it names the same batch. */
  batchId?: string
  /** What a headline that names work is about, so the bars beside it show the same work. */
  subject?: 'processing' | 'import'
  /** The import run whose state the headline gives, when its subject is an import. */
  importId?: string
  /** The headline is a held slot itself; `batchId` is its holder, maybe not the open batch. */
  heldSlot?: true
}

export type WorkSummaryInput = {
  data: HeaderWorkDto | undefined
  /** The open batch; outside a batch the read leaves out other batches' settled failures. */
  batchId?: string
  batchTitle?: string
  /** The open batch's counts, the same as its bars: its Match work and its stages' jobs. */
  counts?: BatchCounts
  unavailable: boolean
  fresh: boolean
}

/** Import runs come after the Processing steps, under their own name. */
const STEPS = [...PLANNED.map(capitalised), 'Import']

function stepOf(stage: string, kind: WorkItem['kind'] | 'session') {
  if (kind === 'import') {
    return 'Import'
  }

  return capitalised(PLANNED_STEP[stage] ?? stage)
}

type Entry = { step: string; jobs: number }

/** A pause stops agents, so what they queued or asked waits behind it; imports run on. */
function pausedState(state: WorkState, paused: boolean): WorkState {
  return paused && (state === 'queued' || state === 'waiting_for_you') ? 'paused' : state
}

/** The steps with jobs in a state, in plan order, counting each job once. */
function stepsIn(state: WorkState, work: WorkItem[], sessions: Session[], paused = false): Entry[] {
  const jobs = new Map<string, string>()
  for (const item of work) {
    if (pausedState(jobState(item), paused && item.kind === 'processing') === state) {
      jobs.set(item.id, stepOf(item.stage, item.kind))
    }
  }
  // A session whose job the work list leaves out still counts, once.
  const listed = new Set(work.map((item) => item.id))
  for (const session of sessions) {
    if (!listed.has(session.job_id) && pausedState(sessionState(session), paused) === state) {
      jobs.set(session.job_id, stepOf(session.stage, 'session'))
    }
  }

  return STEPS.map((step) => ({
    step,
    jobs: [...jobs.values()].filter((own) => own === step).length,
  })).filter((entry) => entry.jobs > 0)
}

function sessionState(session: Session) {
  return workState(session.session_state ?? session.state, { occupiesLane: session.occupies_lane })
}

function phrase(entry: Entry, words: string, counted: boolean) {
  return counted ? `${entry.step} ${words} · ${entry.jobs}` : `${entry.step} ${words}`
}

const shortOf = (entry: Entry, counted: boolean) =>
  counted ? `${entry.step} · ${entry.jobs}` : entry.step

/** Imports that left changes unmade, which no other wait's words fit; null for none. */
function unmadeImports(work: WorkItem[], counted: boolean) {
  const unmade = work.filter(leftUnmade)
  if (unmade.length === 0) {
    return null
  }
  return {
    text: 'Some import changes weren’t made',
    short: shortOf({ step: 'Import', jobs: unmade.length }, counted),
    state: 'waiting_for_you' as const,
    subject: 'import' as const,
    importId: unmade[0].id,
    over: true as const,
  }
}

/** Failures first, then what waits for the operator; without counts when the list is cut. */
function attention(
  work: WorkItem[],
  sessions: Session[],
  read: { counted: boolean; failures: boolean; paused: boolean },
): Need[] {
  const { counted, failures, paused } = read
  const failed = failures ? stepsIn('failed', work, sessions) : []
  const others = work.filter((item) => !leftUnmade(item))
  const waiting = stepsIn('waiting_for_you', others, sessions, paused)
  // Set aside with the failures away from its batch: the round is over, and holds nothing up.
  const unmade = failures ? unmadeImports(work, counted) : null

  const about = (state: WorkState, step: string) => headlineSubject(others, state, step)

  return [
    ...failed.map((entry) => ({
      text: phrase(entry, 'failed', counted),
      short: shortOf(entry, counted),
      state: 'failed' as const,
      ...about('failed', entry.step),
    })),
    ...waiting.map((entry) => ({
      text: phrase(entry, 'waiting for you', counted),
      short: shortOf(entry, counted),
      state: 'waiting_for_you' as const,
      ...about('waiting_for_you', entry.step),
    })),
    ...(unmade ? [unmade] : []),
  ]
}

type Need = {
  text: string
  short: string
  state: 'failed' | 'waiting_for_you'
  subject?: 'processing' | 'import'
  importId?: string
  /** Of an import that is over and holds nothing up, so it never leads away from its batch. */
  over?: true
}

type MatchKey = 'questions' | 'unavailable' | 'unsettled'

/** Match's words for each row cause that needs the operator, and the lots it counts. */
const MATCH_NEEDS: Partial<Record<StageCause, (match: MatchWorkDto) => [string, MatchKey]>> = {
  // The answer command refuses in an archived batch, so the choice waits for its Resume.
  match_question: (match) => [
    match.archived_batch ? 'Resume archived batch for Match' : 'Match waiting for you',
    'questions',
  ],
  match_unavailable: (match) => [
    match.archived_batch
      ? 'Resume archived batch to search InvenTree again'
      : 'Match couldn’t search InvenTree',
    'unavailable',
  ],
  match_archived: () => ['Resume archived batch for Match', 'unsettled'],
}

function matchNeed(cause: StageCause | undefined, match: MatchWorkDto) {
  return cause ? MATCH_NEEDS[cause]?.(match) : undefined
}

/**
 * What the open batch's counted rows and listed imports need of the operator, most pressing first:
 * failures, then Match's needs, then agents and imports waiting. A failed import doesn't lead one
 * at work. Each row's need comes from its
 * cause, so a pause or a running turn that outranks a wait keeps the wait out of the headline.
 */
function countedNeeds(rows: readonly CountedRow[], counts: BatchCounts, imports: Imports): Need[] {
  const label = (row: CountedRow) => row.step.label

  const failed = rows
    .filter((row) => row.step.cause === 'failed')
    .map((row) => stageNeed(label(row), 'failed', counts.steps[row.stage].failed))
  const match = new Map<string, number>()
  for (const row of rows) {
    const need = counts.match && matchNeed(row.step.cause, counts.match)
    const own =
      counts.match && (row.stage === 'examine' || row.stage === 'research')
        ? counts.match[row.stage]
        : undefined
    if (need && own) {
      match.set(need[0], (match.get(need[0]) ?? 0) + own[need[1]])
    }
  }
  const waiting = rows
    .filter((row) => row.step.cause === 'agent_waiting')
    .map((row) => stageNeed(label(row), 'waiting_for_you', waitingJobs(counts, row.stage)))

  return [
    ...failed,
    ...imports.failed,
    ...[...match].map(([text, lots]) => ({
      text: `${text} · ${lots}`,
      short: `Match · ${lots}`,
      state: 'waiting_for_you' as const,
    })),
    ...waiting,
    ...imports.waiting,
    ...imports.unmade,
  ]
}

function waitingJobs(counts: BatchCounts, stage: Stage) {
  const own = counts.steps[stage]
  return own.waiting || own.questions
}

function stageNeed(step: string, state: Need['state'], jobs: number): Need {
  const words = state === 'failed' ? 'failed' : 'waiting for you'
  return { text: `${step} ${words} · ${jobs}`, short: `${step} · ${jobs}`, state }
}

/** Waits a row shows behind a cause that outranks them, such as a pause or a running turn. */
function secondaryWaits(rows: readonly CountedRow[], counts: BatchCounts) {
  return rows
    .filter((row) => row.step.cause !== 'agent_waiting' && waitingJobs(counts, row.stage) > 0)
    .map((row) => stageNeed(row.step.label, 'waiting_for_you', waitingJobs(counts, row.stage)).text)
}

/**
 * The listed imports' needs, and the first run working or queued, by its ID. While one works,
 * `behind` has what the others failed or left unmade, for the detail rather than the headline.
 */
type Imports = {
  failed: Need[]
  behind: Need[]
  waiting: Need[]
  unmade: Need[]
  working?: string
  queued?: string
}

/** The open batch's listed imports, which the Processing counts don't cover. */
function listedImports(work: WorkItem[], counted: boolean): Imports {
  const imports = work.filter((item) => item.kind === 'import')
  const own = imports.filter((item) => !leftUnmade(item))
  const left = unmadeImports(imports, counted)
  const unmade = left ? [left] : []

  const first = (state: WorkState) => own.find((item) => jobState(item) === state)?.id

  const entries = (state: 'failed' | 'waiting_for_you') =>
    stepsIn(state, own, []).map((entry) => ({
      text: phrase(entry, state === 'failed' ? 'failed' : 'waiting for you', counted),
      short: shortOf(entry, counted),
      state,
      subject: 'import' as const,
      importId: first(state),
    }))

  const working = first('working')
  const failed = entries('failed')
  return {
    failed: working ? [] : failed,
    behind: working ? [...failed, ...unmade] : [],
    waiting: entries('waiting_for_you'),
    unmade: working ? [] : unmade,
    working,
    queued: first('queued'),
  }
}

type CountedRow = { stage: Stage; step: StageStep }

/** "2 agents working" from sessions holding a slot, else the first step with working jobs. */
function working(
  work: WorkItem[],
  sessions: Session[],
  truncated: boolean,
): { step: string; text: string } | undefined {
  const holding = sessions.filter((session) => session.occupies_lane).length
  if (holding > 0) {
    const more = truncated ? '+' : ''
    return {
      step: 'Agents',
      text: `${holding}${more} ${holding === 1 && !more ? 'agent' : 'agents'} working`,
    }
  }
  const step = stepsIn('working', work, sessions)[0]

  return step && { step: step.step, text: `${step.step} working` }
}

/** What an operator looks for first across batches; paused work waits for a Resume, so it is last. */
const LEADS: WorkState[] = ['waiting_for_you', 'working', 'queued', 'paused']

/**
 * Outside a batch, the headline of the batch that most needs saying, by the headline each would
 * have of its own; listed work and sessions break a tie, then the read's order of counted batches.
 */
function leadingSummary(data: HeaderWorkDto): WorkSummary {
  const batches = new Set([
    ...data.work.map((item) => item.batch_id),
    ...data.active_sessions.map((session) => session.batch_id),
    ...(data.batch_steps ?? []).map((entry) => entry.batch_id),
  ])
  const summaries = [...batches].map((scope) => {
    const counts = batchStepCounts(data, scope, undefined)
    return batchSummary({
      data,
      scope,
      counts: counts && withoutFailures(counts),
      inBatch: false,
      holder: undefined,
    })
  })

  const leading = (state: WorkState) => summaries.find((summary) => summary.state === state)

  const [waiting, working, ...later] = LEADS.map(leading)
  const holder = laneHolder(data, undefined)
  return (
    waiting ??
    working ??
    (holder ? heldSummary(holder) : later.find((summary) => summary !== undefined)) ??
    ACTIVITY
  )
}

/** The batch whose session holds a slot: the open one's first, as the lane is shared. */
function laneHolder(data: HeaderWorkDto, batchId: string | undefined) {
  const holders = data.active_sessions
    .filter((session) => session.occupies_lane)
    .map((session) => session.batch_id)
  return holders.find((holder) => holder === batchId) ?? holders[0]
}

function heldSummary(holder: string): WorkSummary {
  return {
    headline: 'Agent lane in use',
    state: 'working',
    idle: false,
    batchId: holder,
    heldSlot: true,
  }
}

const UNAVAILABLE: WorkSummary = { headline: 'Status unavailable', idle: false }
const UPDATING: WorkSummary = { headline: 'Updating…', idle: false }
const INCOMPLETE: WorkSummary = { headline: 'Status incomplete', idle: false }
const ACTIVITY: WorkSummary = { headline: 'Agent activity', idle: false }

/**
 * What the masthead says about agent work. Inside a batch it names failed and waiting steps, and
 * says "no agents working" only with proof; outside one it names active and waiting work only,
 * because other batches' settled failures are not in the read. It never claims all is done.
 */
export function workSummary({
  data,
  batchId,
  batchTitle,
  counts,
  unavailable,
  fresh,
}: WorkSummaryInput): WorkSummary {
  if (unavailable) {
    return UNAVAILABLE
  }
  if (!data || !fresh) {
    return UPDATING
  }

  if (batchId === undefined) {
    return leadingSummary(data)
  }
  return batchSummary({
    data,
    scope: batchId,
    batchTitle,
    counts,
    inBatch: true,
    holder: laneHolder(data, batchId),
  })
}

type BatchSummaryInput = {
  data: HeaderWorkDto
  scope: string
  batchTitle?: string
  counts: BatchCounts | undefined
  /** Outside a batch the read leaves out settled failures, so none is named and idle isn't proven. */
  inBatch: boolean
  /** The batch holding a slot, which can be another; absent where the caller weighs it itself. */
  holder: string | undefined
}

/** One batch's headline, from its counts where a read has them, else from its listed work. */
function batchSummary(input: BatchSummaryInput): WorkSummary {
  const { data, scope, batchTitle, counts, inBatch, holder } = input
  const work = data.work.filter((item) => item.batch_id === scope)
  const sessions = data.active_sessions.filter((session) => session.batch_id === scope)
  if (counts) {
    return countedSummary({ ...input, counts, work })
  }
  // TODO(#1341): an uncounted batch's sessions join its headline but not its bars, so they can differ.
  const active = working(work, sessions, data.sessions_truncated)

  const about = (state: WorkState, step: string) => headlineSubject(work, state, step)

  const counted = !data.work_truncated
  const paused = batchPaused(data, scope, undefined)
  const all = attention(work, sessions, { counted, failures: inBatch, paused })
  // As `countedNeeds` has it: an import at work leads what another import failed.
  const importing = work.some((item) => item.kind === 'import' && jobState(item) === 'working')

  const isBehind = ({ subject, state, over }: Need) =>
    importing && subject === 'import' && (state === 'failed' || over === true)

  const needs = all.filter((need) => !isBehind(need))
  const behind = all.filter(isBehind).map(({ text }) => text)
  if (needs.length > 0) {
    return {
      ...needsSummary(needs, active?.text, scope, behind),
      subject: needs[0].subject,
      importId: needs[0].importId,
    }
  }
  if (inBatch && data.work_truncated) {
    return INCOMPLETE
  }
  if (active) {
    return {
      headline: active.text,
      detail: behind.length ? behind.join(', ') : undefined,
      state: 'working',
      idle: false,
      batchId: scope,
      ...about('working', active.step),
    }
  }
  if (holder) {
    return heldSummary(holder)
  }
  for (const state of ['paused', 'queued'] as const) {
    const next = stepsIn(state, work, sessions, paused)[0]
    if (next) {
      return {
        headline: `${next.step} ${state}`,
        state,
        idle: false,
        batchId: scope,
        ...about(state, next.step),
      }
    }
  }
  if (!inBatch) {
    return ACTIVITY
  }

  return idleSummary(data, batchTitle, scope)
}

/** What an uncounted batch's headline is about: the first import in its state, or Processing. */
function headlineSubject(
  work: WorkItem[],
  state: WorkState,
  step: string,
): Pick<WorkSummary, 'subject' | 'importId'> {
  if (step !== 'Import') {
    return { subject: 'processing' }
  }
  const run = work.find((item) => item.kind === 'import' && jobState(item) === state)
  return { subject: 'import', importId: run?.id }
}

function needsSummary(
  needs: Need[],
  active: string | undefined,
  scope: string | undefined,
  more: string[] = [],
) {
  const [first, ...rest] = needs
  // Work still under way follows what needs the operator.
  const after = [...rest.map((entry) => entry.text), ...more, active].filter(Boolean)
  return {
    headline: first.text,
    short: first.short,
    detail: after.length ? after.join(', ') : undefined,
    state: first.state,
    idle: false,
    batchId: scope,
  }
}

function idleSummary(data: HeaderWorkDto, batchTitle: string | undefined, scope?: string) {
  if (data.sessions_truncated) {
    return INCOMPLETE
  }

  return {
    headline: `${batchTitle ?? 'This batch'} · no agents working`,
    idle: true,
    batchId: scope,
  }
}

/**
 * The open batch's headline from its counted rows, resolved as its bars and popover resolve them,
 * so a pause, Match and jobs the work list leaves out decide it as they decide the rows. Listed
 * imports, which the counts don't cover, join them; sessions only name the agents of a row that is
 * working, and a held lane is said apart from the batch.
 */
function countedSummary(
  input: BatchSummaryInput & { counts: BatchCounts; work: WorkItem[] },
): WorkSummary {
  const { counts, scope } = input
  const segments = processingSegments(input.work, counts, counts.paused)
  const rows = PLANNED.map((stage, index) => ({ stage, step: segments[index] }))
  const imports = listedImports(input.work, !input.data.work_truncated)

  const first = (cause: StageCause) => rows.find((row) => row.step.cause === cause)

  const running = first('agent_running')
  // The row's pill gives how many are working, from the counts; sessions name no agents here.
  const active = running && `${running.step.label} working`
  const needs = countedNeeds(rows, counts, imports).filter(
    (need) => input.inBatch || (need.state !== 'failed' && !need.over),
  )
  const failedBehind = input.inBatch ? imports.behind.map(({ text }) => text) : []
  const waits = [...failedBehind, ...secondaryWaits(rows, counts)]
  if (needs.length > 0) {
    return {
      ...needsSummary(needs, active, scope, waits),
      subject: needs[0].subject ?? 'processing',
      importId: needs[0].importId,
    }
  }

  const detail = waits.length ? waits.join(', ') : undefined

  const summary = (headline: string, state: WorkState, importId?: string) => ({
    headline,
    state,
    detail,
    idle: false,
    batchId: scope,
    subject: importId ? ('import' as const) : ('processing' as const),
    importId,
  })

  if (active) {
    return summary(active, 'working')
  }
  if (first('match_searching')) {
    return summary('Match searching InvenTree', 'working')
  }
  if (imports.working) {
    return summary('Import working', 'working', imports.working)
  }
  if (input.holder) {
    return { ...heldSummary(input.holder), detail }
  }
  // Away from a batch, a pause or an untouched lot alone is not work under way.
  if (!input.inBatch && !hasWorkUnderWay(counts.steps, counts.match)) {
    return imports.queued ? summary('Import queued', 'queued', imports.queued) : ACTIVITY
  }
  const paused = first('paused')
  if (paused) {
    return summary(`${paused.step.label} paused`, 'paused')
  }
  const queued = first('agent_queued')
  if (queued) {
    return summary(`${queued.step.label} queued`, 'queued')
  }
  // Lots held for Match, its questions awaiting a new search, or lots still to be matched.
  if (rows.some((row) => row.step.cause?.startsWith('match_'))) {
    return summary('Match queued', 'queued')
  }
  if (imports.queued) {
    return summary('Import queued', 'queued', imports.queued)
  }
  if (!input.inBatch) {
    return ACTIVITY
  }
  // The counts don't cover imports, so a cut work list can't prove the batch idle.
  if (input.data.work_truncated) {
    return INCOMPLETE
  }

  return idleSummary(input.data, input.batchTitle, scope)
}
