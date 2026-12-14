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

/**
 * What the server itself must settle before a queued message or turn runs, after the operator's
 * steps: Match must clear the lot, the lot's identity must be current again, or Inventory's
 * Research and Images must be current.
 */
export const SESSION_CONTINUATION_WAITS = ['match', 'identity', 'inventory'] as const

/**
 * Settled turns in a row that ended `interrupted` after which the session no longer wakes: only
 * Start fresh continues it (a lot group's, one lot at a time), as `crashed`.
 */
export const CRASHED_TURN_LIMIT = 3

/**
 * Why a session that a fresh one replaces won't run again. `crashed` is read level 3's; a level-1
 * or level-2 read gets `failed` in its place.
 */
export const SESSION_STOPPED_CAUSES = [
  'cancelled',
  'failed',
  'resume_unavailable',
  'waiting_for_login',
  'crashed',
] as const

/**
 * How a lot left its group's session, as its retained membership records it: released (its
 * identity changed, or Start fresh moved it to another session), finished (Match skips its stage),
 * cancelled or failed.
 */
export const SESSION_LOT_DEPARTURES = ['released', 'finished', 'cancelled', 'failed'] as const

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
  /**
   * Present with `message`, `queued` or `none` when a gate past the operator's steps parks the work:
   * a message is taken and queued, but no turn reads it until each of these clears.
   */
  waits_for: Type.Optional(
    Type.Array(choice(SESSION_CONTINUATION_WAITS), {
      minItems: 1,
      maxItems: SESSION_CONTINUATION_WAITS.length,
      uniqueItems: true,
    }),
  ),
  /** Present with `fresh`: why this session won't run again. */
  stopped: Type.Optional(choice(SESSION_STOPPED_CAUSES)),
  /**
   * Present with `stopped` `crashed` when other lots are still active in the session beside the
   * viewing one: a fresh session continues the viewing lot only, and each other lot needs its own
   * Start fresh.
   */
  lot_group: Type.Optional(Type.Literal(true)),
  /**
   * Present with `fresh` when Start fresh is refused now for a reason no step in `needs` clears,
   * such as Match still holding the lot.
   */
  fresh_refusal: Type.Optional(choice(START_FRESH_REFUSALS)),
  /**
   * Present, except with `replaced` or `history`, when the lot is in a lot group whose session
   * doesn't read its messages: Match holds it, or it has left, so the lot's standing reads the
   * same everywhere. With `message`, `queued` or `none`, `via` is a lot still in the session whose
   * message the session takes instead, one whose message wakes a turn where there is one; null
   * when none can take one (with `message`, the action is then `none`). With `running` or
   * `fresh`, `via` is null.
   */
  lot: Type.Optional(
    object({
      standing: choice(['held', 'departed']),
      /**
       * Present exactly when `standing` is `departed`: how the lot left, from its retained
       * membership, so every view names it the same way. Read level 3's; older reads omit it.
       */
      departure: Type.Optional(choice(SESSION_LOT_DEPARTURES)),
      via: Type.Union([object({ job_id: Id, lot_id: Id }), Type.Null()]),
    }),
  ),
})
export type SessionContinuationDto = Static<typeof SessionContinuation>
export type SessionContinuationStep = (typeof SESSION_CONTINUATION_STEPS)[number]
export type SessionContinuationWait = (typeof SESSION_CONTINUATION_WAITS)[number]
export type SessionLotDeparture = (typeof SESSION_LOT_DEPARTURES)[number]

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
  crashed: `This session's last ${CRASHED_TURN_LIMIT} turns stopped before they finished, so it won't continue by itself or on a message. A fresh session starts with its unread messages.`,
}

const GROUP_FRESH_WORDS =
  'This session also works on other lots: a fresh session is for this lot only, and each other lot needs its own Start fresh.'

const LOT_WORDS = {
  held: "Match holds this lot, so the session doesn't read its messages.",
  departed: "This lot has left the session, so the session doesn't read its messages.",
} as const

const WAIT_WORDS: Record<SessionContinuationWait, string> = {
  match: 'Match clears the lot',
  identity: "the lot's identity is current again",
  inventory: "the lot's Research and Images are current",
}

/** What the server must settle first, as one phrase: "Match clears the lot and …". */
export function continuationWaitWords(waits: readonly SessionContinuationWait[]) {
  return waits.map((wait) => WAIT_WORDS[wait]).join(' and ')
}

/** The sentence for a message taken while a gate parks the session; empty when none does. */
function queuedUntil(waits: readonly SessionContinuationWait[] | undefined) {
  return waits?.length
    ? `The message waits in the queue until ${continuationWaitWords(waits)}; the session reads it then.`
    : ''
}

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
  const { action, needs, lot, waits_for: waits } = continuation
  const why = continuationReasons(needs)
  switch (action) {
    case 'message': {
      const send = !lot
        ? waits?.length
          ? 'send the session a message'
          : 'send the session a message to continue it'
        : viaLabel
          ? `send the message from ${viaLabel}, a lot still in this session`
          : 'send the message from a lot still in this session'
      return sentences([
        lot ? LOT_WORDS[lot.standing] : '',
        why,
        continuationSteps(needs, send),
        queuedUntil(waits),
      ])
    }
    case 'queued': {
      const runs = waits?.length
        ? `the queued session continues once ${continuationWaitWords(waits)}`
        : 'the queued session continues'
      return sentences([
        lot ? LOT_WORDS[lot.standing] : '',
        needs.length || waits?.length
          ? sentences([why, continuationSteps(needs, runs)])
          : 'The session is queued to continue.',
      ])
    }
    case 'fresh': {
      const stopped = sentences([
        STOPPED_WORDS[continuation.stopped ?? 'failed'],
        continuation.lot_group ? GROUP_FRESH_WORDS : '',
      ])
      if (continuation.fresh_refusal) {
        return sentences([
          stopped,
          why,
          `A fresh session can’t start yet. ${START_FRESH_REFUSAL_TEXT[continuation.fresh_refusal]}`,
        ])
      }
      return sentences([stopped, why, continuationSteps(needs, 'start a fresh session')])
    }
    case 'replaced':
      return "A newer session took over from this one, so this one won't continue."
    case 'history':
      return "This session won't continue. It is kept as history."
    case 'none':
      if (lot) {
        return needs.length
          ? sentences([
              LOT_WORDS[lot.standing],
              'No lot in the session can take a message now.',
              why,
              continuationSteps(needs, 'it goes on once Match clears a lot'),
            ])
          : `${LOT_WORDS[lot.standing]} No lot in the session can take a message now; it goes on once Match clears one.`
      }
      return null
    case 'running':
      return null
  }
}

/** The part of a continuation that says whether, and why, only a fresh session continues it. */
export type ContinuationStop = {
  action: SessionContinuationDto['action']
  stopped?: SessionContinuationDto['stopped']
}

/**
 * Whether an interrupted session can't continue on a message, so it counts as failed rather than
 * waiting for the operator: its conversation can't be resumed, or its continuation is Start fresh
 * after the crash limit. Counts and pills ask this, so they agree with the advice.
 */
export function interruptedCannotResume(
  sessionState: string | null | undefined,
  continuation: ContinuationStop | null | undefined,
) {
  return (
    sessionState === 'resume_unavailable' ||
    (continuation?.action === 'fresh' && continuation.stopped === 'crashed')
  )
}
