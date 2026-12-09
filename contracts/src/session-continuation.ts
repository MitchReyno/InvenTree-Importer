import { Type, type Static } from '@sinclair/typebox'
import { object } from './capture-primitives.ts'
import { Id } from './scalars.ts'
import { START_FRESH_REFUSALS, START_FRESH_REFUSAL_TEXT } from './start-fresh-refusals.ts'

/** A union of the literals, keeping each literal in the static type. */
const choice = <const T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal<T>(value)))

/**
 * What continues a session, from one lot's view of it:
 * - `message`: a message the operator sends resumes it.
 * - `queued`: it is queued to continue.
 * - `running`: a turn is running or still settling.
 * - `fresh`: it never runs again; a fresh session takes over.
 * - `replaced`: a newer session holds the lot; this one is history.
 * - `history`: nothing continues it and no newer session holds the lot yet.
 * - `none`: nothing the operator can do continues it now.
 */
export const SESSION_CONTINUATION_ACTIONS = [
  'message',
  'queued',
  'running',
  'fresh',
  'replaced',
  'history',
  'none',
] as const

/** What the operator must do before the action, in the order to do it. */
export const SESSION_CONTINUATION_STEPS = ['resume_agents', 'unarchive', 'sign_in'] as const

/** Why a session that a fresh one replaces won't run again. */
export const SESSION_STOPPED_CAUSES = [
  'cancelled',
  'failed',
  'resume_unavailable',
  'waiting_for_login',
] as const

/**
 * How a session continues, worked out by the intake server from the facts its gates use. Clients
 * render it; they don't work it out again.
 */
export const SessionContinuation = object({
  action: choice(SESSION_CONTINUATION_ACTIONS),
  needs: Type.Array(choice(SESSION_CONTINUATION_STEPS), {
    maxItems: SESSION_CONTINUATION_STEPS.length,
    uniqueItems: true,
  }),
  /** Present with `fresh`: why this session won't run again. */
  stopped: Type.Optional(choice(SESSION_STOPPED_CAUSES)),
  /**
   * Present with `fresh` when Start fresh is refused now for a reason no step in `needs` clears,
   * such as Match still holding the lot.
   */
  fresh_refusal: Type.Optional(choice(START_FRESH_REFUSALS)),
  /**
   * Present when the lot is in a lot group whose session doesn't read its messages: Match holds
   * it, or it has left. `via` is a lot still in the session to message instead; null when none can
   * take one, with the action `none`.
   */
  lot: Type.Optional(
    object({
      standing: choice(['held', 'departed']),
      via: Type.Union([object({ job_id: Id, lot_id: Id }), Type.Null()]),
    }),
  ),
})
export type SessionContinuationDto = Static<typeof SessionContinuation>
export type SessionContinuationStep = (typeof SESSION_CONTINUATION_STEPS)[number]

const STEP_WORDS: Record<SessionContinuationStep, string> = {
  resume_agents: "resume the batch's agents",
  unarchive: 'press Resume archived batch',
  sign_in: 'sign the agent in again',
}

const STEP_REASONS: Record<SessionContinuationStep, string> = {
  resume_agents: "The batch's agents are paused.",
  unarchive: 'The batch is archived.',
  sign_in: 'The agent is signed out.',
}

const STOPPED_WORDS: Record<(typeof SESSION_STOPPED_CAUSES)[number], string> = {
  cancelled: "This session was cancelled, so it won't continue.",
  failed: "This session can't continue.",
  resume_unavailable: "This session can't be resumed.",
  waiting_for_login: "This session can't continue.",
}

const LOT_WORDS = {
  held: "Match holds this lot, so the session doesn't read its messages.",
  departed: "This lot has left the session, so the session doesn't read its messages.",
} as const

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** The operator's steps in order, as one phrase: "resume the batch's agents, then …". */
export function continuationStepWords(needs: readonly SessionContinuationStep[]) {
  return needs.map((step) => STEP_WORDS[step]).join(', then ')
}

/** The operator's steps, then the action, as one instruction: "Do this, then that." */
export function continuationSteps(
  needs: readonly SessionContinuationStep[],
  action: string,
): string {
  const clauses = [...needs.map((step) => STEP_WORDS[step]), action]
  return `${capitalized(clauses.join(', then '))}.`
}

function sentences(parts: readonly string[]) {
  return parts.filter((part) => part !== '').join(' ')
}

/** Why each step is needed, in the steps' order. */
export function continuationReasons(needs: readonly SessionContinuationStep[]) {
  return needs.map((step) => STEP_REASONS[step]).join(' ')
}

/**
 * The advice for a session's continuation, as the failure read and every page word it; null when
 * there is nothing to advise (a running session, or one with no session state).
 */
export function continuationAdvice(
  continuation: SessionContinuationDto,
  /** The name of the lot to message instead, where the page knows it. */
  { viaLabel }: { viaLabel?: string } = {},
): string | null {
  const { action, needs, lot } = continuation
  const why = continuationReasons(needs)
  switch (action) {
    case 'message':
      if (lot) {
        return sentences([
          LOT_WORDS[lot.standing],
          why,
          continuationSteps(
            needs,
            viaLabel
              ? `send the message from ${viaLabel}, a lot still in this session`
              : 'send the message from a lot still in this session',
          ),
        ])
      }
      return sentences([why, continuationSteps(needs, 'send the session a message to continue it')])
    case 'queued':
      return needs.length
        ? sentences([why, continuationSteps(needs, 'the queued session continues')])
        : 'The session is queued to continue.'
    case 'fresh':
      if (continuation.fresh_refusal) {
        return sentences([
          STOPPED_WORDS[continuation.stopped ?? 'failed'],
          why,
          `A fresh session can’t start yet. ${START_FRESH_REFUSAL_TEXT[continuation.fresh_refusal]}`,
        ])
      }
      return sentences([
        STOPPED_WORDS[continuation.stopped ?? 'failed'],
        why,
        continuationSteps(needs, 'start a fresh session'),
      ])
    case 'replaced':
      return "A newer session took over from this one, so this one won't continue."
    case 'history':
      return "This session won't continue. It is kept as history."
    case 'none':
      if (lot) {
        return `${LOT_WORDS[lot.standing]} No lot in the session can take a message now; it goes on once Match clears one.`
      }
      return null
    case 'running':
      return null
  }
}
