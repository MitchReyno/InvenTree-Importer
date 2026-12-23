import type { HeaderWorkDto, MatchWorkDto } from '@invimport/contracts'
import type { WorkState } from '#/components/ui'
import {
  type BatchCounts,
  batchStages,
  batchStepCounts,
  capitalised,
  jobState,
  PLANNED,
  PLANNED_STEP,
  processingSegments,
  type Stage,
  type StageCause,
  type StageStep,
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
  /** The headline is a held slot itself, whichever batch holds it. */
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

/** The steps with jobs in a state, in plan order, counting each job once. */
function stepsIn(state: WorkState, work: WorkItem[], sessions: Session[]): Entry[] {
  const jobs = new Map<string, string>()
  for (const item of work) {
    if (jobState(item) === state) {
      jobs.set(item.id, stepOf(item.stage, item.kind))
    }
  }
  // A session whose job the work list leaves out still counts, once.
  const listed = new Set(work.map((item) => item.id))
  for (const session of sessions) {
    if (!listed.has(session.job_id) && sessionState(session) === state) {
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

/** Failures first, then what waits for the operator; without counts when the list is cut. */
function attention(work: WorkItem[], sessions: Session[], counted: boolean, failures: boolean) {
  const failed = failures ? stepsIn('failed', work, sessions) : []
  const waiting = stepsIn('waiting_for_you', work, sessions)

  const short = (entry: Entry) => (counted ? `${entry.step} · ${entry.jobs}` : entry.step)

  return [
    ...failed.map((entry) => ({
      step: entry.step,
      text: phrase(entry, 'failed', counted),
      short: short(entry),
      state: 'failed' as const,
    })),
    ...waiting.map((entry) => ({
      step: entry.step,
      text: phrase(entry, 'waiting for you', counted),
      short: short(entry),
      state: 'waiting_for_you' as const,
    })),
  ]
}

type Need = {
  text: string
  short: string
  state: 'failed' | 'waiting_for_you'
  subject?: 'import'
  importId?: string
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
 * failures, then Match's needs, then agents and imports waiting. Each row's need comes from its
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

/** The listed imports' needs, and the first run working or queued, by its ID. */
type Imports = { failed: Need[]; waiting: Need[]; working?: string; queued?: string }

/** The open batch's listed imports, which the Processing counts don't cover. */
function listedImports(work: WorkItem[], counted: boolean): Imports {
  const own = work.filter((item) => item.kind === 'import')

  const first = (state: WorkState) => own.find((item) => jobState(item) === state)?.id

  const entries = (state: 'failed' | 'waiting_for_you') =>
    stepsIn(state, own, []).map((entry) => ({
      text: phrase(entry, state === 'failed' ? 'failed' : 'waiting for you', counted),
      short: counted ? `${entry.step} · ${entry.jobs}` : entry.step,
      state,
      subject: 'import' as const,
      importId: first(state),
    }))

  return {
    failed: entries('failed'),
    waiting: entries('waiting_for_you'),
    working: first('working'),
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

/**
 * Outside a batch, the one batch the headline describes: the first waiting for the operator, else
 * the first with work under way, else the first with queued work.
 */
// TODO(#588): picks only from listed jobs and sessions, so a counted batch with no listed work is skipped.
function focusBatch(data: HeaderWorkDto) {
  const batchesIn = (state: WorkState) => [
    ...data.work.filter((item) => jobState(item) === state).map((item) => item.batch_id),
    ...data.active_sessions
      .filter((session) => sessionState(session) === state)
      .map((session) => session.batch_id),
  ]

  return (['waiting_for_you', 'working', 'queued'] as const)
    .map((state) => batchesIn(state)[0])
    .find((batch) => batch !== undefined)
}

const UNAVAILABLE: WorkSummary = { headline: 'Status unavailable', idle: false }
const UPDATING: WorkSummary = { headline: 'Updating…', idle: false }
const INCOMPLETE: WorkSummary = { headline: 'Status incomplete', idle: false }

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

  const inBatch = batchId !== undefined
  const scope = batchId ?? focusBatch(data)
  const work = data.work.filter((item) => item.batch_id === scope)
  const sessions = data.active_sessions.filter((session) => session.batch_id === scope)
  // The holder can belong to another batch of this target.
  const laneHeld = data.active_sessions.some((session) => session.occupies_lane)
  const active = working(work, sessions, data.sessions_truncated)
  // Outside a batch, the headline's batch is counted in the same read when the header counts it,
  // so its headline and bars resolve from the same rows.
  const scopeCounts = inBatch ? counts : batchStepCounts(data, scope, undefined)
  if (scopeCounts) {
    return countedSummary({
      counts: scopeCounts,
      work,
      laneHeld,
      scope,
      batchTitle,
      data,
      inBatch,
    })
  }

  const about = (state: WorkState, step: string) => headlineSubject(work, state, step)

  const counted = !data.work_truncated
  const needs = attention(work, sessions, counted, inBatch)
  if (needs.length > 0) {
    return {
      ...needsSummary(needs, active?.text, scope),
      ...about(needs[0].state, needs[0].step),
    }
  }
  if (inBatch && data.work_truncated) {
    return INCOMPLETE
  }
  if (active) {
    return {
      headline: active.text,
      state: 'working',
      idle: false,
      batchId: scope,
      ...about('working', active.step),
    }
  }
  if (laneHeld) {
    return { headline: 'Agent lane in use', state: 'working', idle: false, heldSlot: true }
  }
  const queued = stepsIn('queued', work, sessions)[0]
  if (queued) {
    return {
      headline: `${queued.step} queued`,
      state: 'queued',
      idle: false,
      batchId: scope,
      ...about('queued', queued.step),
    }
  }
  if (!inBatch) {
    return { headline: 'Agent activity', idle: false }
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
function countedSummary(input: {
  counts: BatchCounts
  work: WorkItem[]
  laneHeld: boolean
  scope: string | undefined
  batchTitle: string | undefined
  data: HeaderWorkDto
  /** Outside a batch the read leaves out settled failures, so none is named and idle isn't proven. */
  inBatch: boolean
}): WorkSummary {
  const { counts, scope } = input
  const segments = processingSegments(input.work, counts, counts.paused)
  const rows = batchStages(counts).map((stage, index) => ({ stage, step: segments[index] }))
  const imports = listedImports(input.work, !input.data.work_truncated)

  const first = (cause: StageCause) => rows.find((row) => row.step.cause === cause)

  const running = first('agent_running')
  // The row's pill gives how many are working, from the counts; sessions name no agents here.
  const active = running && `${running.step.label} working`
  const needs = countedNeeds(rows, counts, imports).filter(
    (need) => input.inBatch || need.state !== 'failed',
  )
  const waits = secondaryWaits(rows, counts)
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
  if (input.laneHeld) {
    return { headline: 'Agent lane in use', state: 'working', detail, idle: false, heldSlot: true }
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
    return { headline: 'Agent activity', idle: false }
  }
  // The counts don't cover imports, so a cut work list can't prove the batch idle.
  if (input.data.work_truncated) {
    return INCOMPLETE
  }

  return idleSummary(input.data, input.batchTitle, scope)
}
