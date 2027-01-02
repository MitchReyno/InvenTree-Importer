import {
  AGENT_SETTINGS_STAGES,
  type AgentSettingsStage,
  type ProcessingJobDto,
} from '@invimport/contracts'
import { processingStepFor } from '#/navigation/batch-route'
import type { AnswerFocusTarget } from './answer-outcomes'
import { freshEligibility, type SettingsState, type SourceState } from './fresh-eligibility'
import type { LotStage } from './lot-steps'
import type { ConfirmedAnswerRefusal } from './question-summary'
import type { SourceQuestion } from './source'
import { startFreshReason } from './start-fresh'
import type { ProcessingView } from './types'

/** The steps whose sessions run a provider's model chosen in Settings › Agents. */
export function isAgentStage(
  view: ProcessingView,
): view is Extract<AgentSettingsStage, ProcessingView> {
  return (AGENT_SETTINGS_STAGES as readonly string[]).includes(view)
}

/** The per-lot steps a lot table pill can focus; Examine runs once for the batch. */
export function lotStage(view: ProcessingView): LotStage | null {
  return view === 'research' || view === 'images' ? view : null
}

/** Whether a job belongs on a Processing step; the overview shows every job. */
export function onStep(stage: string, view: ProcessingView) {
  return view === 'overview' || processingStepFor(stage) === view
}

/** A read that failed or paused keeps old data; it is withheld rather than shown as current. */
export function liveRead(read: { isSuccess: boolean; isError: boolean; fetchStatus: string }) {
  return read.isSuccess && !read.isError && read.fetchStatus !== 'paused'
}

/** Session states whose card offers Start fresh: failed, stopped or unable to resume. */
export const RECOVERABLE: ReadonlySet<string> = new Set([
  'cancelled',
  'failed',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])

/** What decides whether Start fresh can run on this page, whatever the job. */
export interface StartFreshContext {
  /** This setup can replace a session. */
  replaceable: boolean
  archived: boolean
  /** The Processing read failed. */
  offline: boolean
  /** A command, this mount's first read or the runner's setup holds every Start fresh. */
  blocked: boolean
  /** The Processing read the jobs' decisions came from. */
  source: SourceState
  /** The agent settings the page holds, where it reads them. */
  settings: SettingsState | undefined
}

/** Why Start fresh can't run for this job now, from its eligibility or this mount's read. */
export function freshUnavailable(
  job: Pick<ProcessingJobDto, 'start_fresh'> | undefined,
  { replaceable, archived, offline, blocked, source, settings }: StartFreshContext,
) {
  if (!replaceable) {
    return 'Start fresh is not available for this setup.'
  }
  if (archived) {
    return startFreshReason({ allowed: false, reason: 'batch_archived' })
  }
  if (offline) {
    return 'Processing status is unavailable.'
  }
  if (blocked) {
    return 'Updating…'
  }
  return freshEligibility(job?.start_fresh, source, settings)
}

/**
 * A refusal that holds whatever attempt the job is on, such as an archived batch or a retired
 * lot; only the attempt's own state waits for the reads to agree.
 */
export function lastingRefusal(
  job: Pick<ProcessingJobDto, 'start_fresh' | 'subject_id'> | undefined,
  context: StartFreshContext,
  retiredLotIds: ReadonlySet<string>,
) {
  // The setup and the archive come first, as the command checks them first.
  if (!context.replaceable || context.archived) {
    return freshUnavailable(undefined, context)
  }
  // The batch read knows a retired lot whatever the job's eligibility says.
  if (job?.subject_id && retiredLotIds.has(job.subject_id)) {
    return startFreshReason({ allowed: false, reason: 'subject_retired' })
  }
  const eligibility = job?.start_fresh
  // Through the same test as any decision, so an overtaken one isn't given as the reason.
  const ofJob =
    eligibility && !eligibility.allowed && eligibility.reason !== 'session_not_replaceable'
      ? freshUnavailable(job, context)
      : undefined
  return ofJob ?? freshUnavailable(undefined, context)
}

/** Where focus goes once a step page's answer folds: the next open question, or "Answered". */
export function nextFocusAfter(
  answeredId: string,
  {
    view,
    onSessionPage,
    questions,
  }: {
    view: ProcessingView
    onSessionPage: boolean
    /** The open questions listed, oldest first. */
    questions: readonly Pick<SourceQuestion, 'id' | 'step'>[]
  },
): AnswerFocusTarget | null {
  // The page mounts forms only for questions in its loaded history, so the form is found then.
  if (onSessionPage) {
    return { kind: 'page_form', after: answeredId }
  }
  if (view === 'overview') {
    return null
  }
  const next = questions.find((question) => question.step === view && question.id !== answeredId)
  return next ? { kind: 'question', questionId: next.id } : { kind: 'answered' }
}

/** A refused or unconfirmed command, and the drawer session it was sent from, if any. */
export type CommandRefusal = {
  message: string
  drawer: { jobId: string; attemptId: string | null } | null
}

/** Whether the refused command was sent from the drawer showing this session. */
export function refusedFrom(
  refusal: CommandRefusal | null,
  jobId: string,
  attemptId: string | null,
) {
  if (!refusal?.drawer || refusal.drawer.jobId !== jobId) {
    return false
  }
  // A lot still waiting for its first session had no attempt to name.
  return refusal.drawer.attemptId === null || refusal.drawer.attemptId === attemptId
}

/** What stays said once the drawer leaves a session: all but the refusal that drawer showed. */
export function refusalAfterLeaving(refusal: CommandRefusal | null, jobId: string | null) {
  return refusal?.drawer && refusal.drawer.jobId === jobId ? null : refusal
}

export const NOT_CONFIRMED =
  'Command not confirmed. Inspect retained status before deciding whether to submit another command.'

/** A command that wasn't confirmed, or was refused, and whose following read failed too. */
export function unreadAfterFailureMessage(
  refusedAnswer: ConfirmedAnswerRefusal | null,
  refusedWhy: string | undefined,
) {
  if (refusedAnswer?.kind === 'stale') {
    // The form holds the send: this answer can't be sent again, even after a refresh.
    return 'The answer wasn\u2019t accepted, and current status is unavailable. Your answer is kept.'
  }
  if (refusedAnswer?.kind === 'retry' && refusedAnswer.beforeLookup) {
    // Only the form knows whether an earlier send of this answer got no reply.
    return 'Current status is unavailable. The answer form says what happened to your answer, which is kept.'
  }
  if (refusedAnswer) {
    // A refusal is confirmed: nothing was saved, and the form already keeps the draft.
    return 'The answer wasn\u2019t accepted, and current status is unavailable. Refresh before sending it again.'
  }
  if (refusedWhy) {
    // Also confirmed, so the reason still holds.
    return `${refusedWhy} Current status is unavailable; refresh before trying again.`
  }
  return 'Command not confirmed and current status is unavailable. Your input and original delivery identity are kept.'
}
