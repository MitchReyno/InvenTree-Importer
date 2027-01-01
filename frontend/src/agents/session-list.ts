import type {
  AgentSessionDto,
  AgentSessionFilter,
  AgentSessionListDto,
  AgentSessionQueryDto,
  ProcessingStateDto,
  SessionFailureSummaryDto,
  SessionStateDto,
} from '@invimport/contracts'
import { failureCauseText } from '@invimport/contracts'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import { processingStepFor, sessionPageHref, type ProcessingStep } from '#/navigation/batch-route'

/** One attempt before a session's current one, from the session list or the history metadata. */
export type EarlierAttempt = {
  id: string
  number: number
  state: ProcessingStateDto
  sessionState: SessionStateDto | null
  /** When it ended, else when it was queued. */
  at: string
  failure?: SessionFailureSummaryDto
  /** The session page that shows it, when that is another lot's than the row's. */
  pageHref?: string
  /** It still holds a slot, though a later session replaced it. */
  occupiesSlot?: boolean
}

/**
 * The other lot's session page that lists a folded attempt. The row's own page needs no link, and
 * the earlier native runner's record, with no session state, is on no page.
 */
// TODO(#448): the link opens the page at its newest history, not at the attempt.
function foldedPageHref(
  session: AgentSessionDto,
  attempt: AgentSessionDto['earlier_attempts'][number],
  step: ProcessingStep,
) {
  const ownPage = attempt.job_id === session.job_id
  const onNoPage = attempt.session_state === null
  if (ownPage || onNoPage) {
    return undefined
  }
  return sessionPageHref(session.batch_id, step, attempt.job_id, attempt.attempt_id)
}

/** A list row's earlier attempts, newest first. */
export function earlierFromList(session: AgentSessionDto): EarlierAttempt[] {
  const step = processingStepFor(session.stage)
  return session.earlier_attempts.map((attempt) => ({
    id: attempt.attempt_id,
    number: attempt.number,
    state: attempt.state,
    sessionState: attempt.session_state,
    at: attempt.ended_at ?? attempt.queued_at,
    failure: attempt.failure,
    pageHref: foldedPageHref(session, attempt, step),
    occupiesSlot: attempt.occupies_slot,
  }))
}

export type SessionListRead = (query?: AgentSessionQueryDto) => Promise<AgentSessionListDto>

/** The browser's local day as two instants, so the server dates Done today by the operator's day. */
export function localDayBounds(now: Date): Pick<AgentSessionQueryDto, 'day_start' | 'day_end'> {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  return { day_start: start.toISOString(), day_end: end.toISOString() }
}

/** Every reader of one query shares its cache entry; a live hint invalidates them all. */
export function sessionListKey(scope: ServerScope, query: AgentSessionQueryDto) {
  return serverQueryKey(
    scope,
    'agent-sessions',
    query.filter ?? 'all',
    query.batch_id ?? 'every-batch',
    query.day_start ?? 'no-day',
    query.before ?? 'newest',
    query.include_display ?? 'base',
  )
}

export const FILTER_LABELS: Record<AgentSessionFilter, string> = {
  needs_attention: 'Needs attention',
  working: 'Working',
  waiting: 'Waiting for you',
  queued: 'Queued',
  done_today: 'Done today',
  all: 'All',
}

/** What a collapsed batch says it has none of. */
export const NOTHING_MATCHES: Record<AgentSessionFilter, string> = {
  needs_attention: 'nothing needs attention',
  working: 'nothing working',
  waiting: 'nothing waiting for you',
  queued: 'nothing queued',
  done_today: 'nothing done today',
  all: 'no sessions',
}

/** Session states stopped until the operator acts: a message resumes `interrupted`; the rest need a fresh conversation. */
export const NEEDS_RECOVERY = new Set([
  'failed',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])

/** Whether a session's current attempt failed or stopped in a way that offers recovery. */
export function needsRecovery(session: Pick<AgentSessionDto, 'state' | 'session_state'>) {
  return NEEDS_RECOVERY.has(session.session_state ?? session.state)
}

/** A failure's headline: its recorded cause in plain words, or that none was recorded. */
export function failureHeadline(failure: SessionFailureSummaryDto | undefined) {
  if (failure?.cause) {
    return failureCauseText(failure.cause)
  }
  return 'Failed · the cause wasn’t recorded'
}

/**
 * Rows of every loaded page, in order, each job and each session once: a job that moved to an
 * earlier page between reads keeps its first place, and so does a group listed under another of
 * its lots once its anchor lot moved on.
 */
export function mergedRows(pages: readonly (AgentSessionListDto | undefined)[]) {
  return suppliedRows(pages).map(({ row }) => row)
}

/** The jobs whose merged row came from a page that isn't current, so its status may be old. */
export function rowsFromStalePages(
  pages: readonly (AgentSessionListDto | undefined)[],
  current: readonly boolean[],
): ReadonlySet<string> {
  return new Set(
    suppliedRows(pages)
      .filter(({ page }) => !current[page])
      .map(({ row }) => row.job_id),
  )
}

/** Each merged row with the index of the page that supplied it. */
function suppliedRows(pages: readonly (AgentSessionListDto | undefined)[]) {
  const seen = new Set<string>()
  const rows: { row: AgentSessionDto; page: number }[] = []
  pages.forEach((list, page) => {
    for (const row of list?.sessions ?? []) {
      if (!seen.has(row.job_id) && !seen.has(row.attempt_id)) {
        seen.add(row.job_id).add(row.attempt_id)
        rows.push({ row, page })
      }
    }
  })
  return rows
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/** "2 earlier attempts failed", or "ended" when not every one of them failed. */
export function earlierAttemptsLabel(count: number, allFailed: boolean) {
  return `${plural(count, 'earlier attempt')} ${allFailed ? 'failed' : 'ended'}`
}

export { plural }
