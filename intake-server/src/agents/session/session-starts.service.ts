import type { Pool } from 'pg'
import { SupervisorLockLostError } from '#/agents/supervisor-fence.service.ts'
import { isBriefDatabaseFailure } from '#/db/brief-failures.ts'
import { keyedFailureRun } from '#/events/failure-run.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { clock } from '#/time/clock.ts'
import type { drivingTurns } from './driving-turns.ts'
import { requireSessionCommand } from './session-execution.service.ts'
import { runSessionTurn, type SessionRunnerDeps } from './session-runner.service.ts'
import { selectStartableSessions, type QueuedEntry } from './session-starts.repository.ts'
import { startRules } from './start-rules.ts'
import { claimTurn, isStartedTurn, type TurnClaim } from './turn/turn-claim.service.ts'

/** How many queued sessions one pass reads. */
export const START_SCAN_LIMIT = 50

/** How long a session that couldn't start is left alone. */
export const SET_ASIDE_MS = 60_000

export interface StartableSession extends QueuedEntry {
  turnCount: bigint
}

/** The sessions the worker would start next, in order. */
export function startableSessions(
  pool: Pool,
  config: ProcessingConfig,
  aside: readonly QueuedEntry[] = [],
  limit = START_SCAN_LIMIT,
): Promise<StartableSession[]> {
  return selectStartableSessions(pool, startRules(config, aside), limit)
}

/** What a pass does to the sessions it reads. */
export interface StartSteps {
  read: (aside: readonly QueuedEntry[]) => Promise<StartableSession[]>
  claim: (session: StartableSession) => Promise<TurnClaim>
  /** Drives the turn `claim` starts, if it starts one. */
  drive: (attemptId: string, claim: Promise<TurnClaim>) => Promise<unknown>
}

/** The steps of a real worker. */
export function workerStartSteps(deps: SessionRunnerDeps, signal: AbortSignal): StartSteps {
  const { config, pool } = deps
  return {
    read: (aside) => startableSessions(pool, config, aside),
    async claim(session) {
      if (session.turnCount === 0n) {
        await requireSessionCommand(pool, config, session.attemptId)
      }
      return claimTurn(deps, session.attemptId)
    },
    drive: (attemptId, claim) => runSessionTurn(deps, attemptId, signal, claim),
  }
}

/** Drops the entries whose time has passed. */
function forgetPast(entries: Map<string, { until: number }>) {
  for (const [key, { until }] of entries) {
    if (until <= clock.now()) {
      entries.delete(key)
    }
  }
}

/**
 * Starts queued sessions: a pass claims them one after another in the order they take slots, and
 * drives each started turn beside it. The caller holds the supervisor lock, so no other worker
 * starts sessions and the pass's order is the only one.
 */
export function sessionStarts(
  steps: StartSteps,
  turns: ReturnType<typeof drivingTurns>,
  signal: AbortSignal,
) {
  /** Sessions that couldn't start, until when. Only in memory: a restart tries them once more. */
  const aside = new Map<string, QueuedEntry & { until: number; putBack: boolean }>()
  /** Each attempt's last started turn for a minute: its turn count, and how often it started there. */
  const lastStarted = new Map<string, { turnCount: bigint; times: number; until: number }>()
  /** Sessions whose last claim met a brief database failure. */
  const interrupted = new Set<string>()
  const failures = keyedFailureRun({
    failed: 'session_start_retrying',
    recovered: 'session_start_recovered',
  })

  const keyOf = (entry: QueuedEntry) => `${entry.attemptId}:${entry.queuedSince.getTime()}`

  function setAside(
    { attemptId, queuedSince }: QueuedEntry,
    until = clock.now() + SET_ASIDE_MS,
    putBack = false,
  ) {
    const key = keyOf({ attemptId, queuedSince })
    aside.set(key, { attemptId, queuedSince, until, putBack })
    interrupted.delete(key)
  }

  function currentAside() {
    forgetPast(aside)
    return [...aside.values()]
  }

  /**
   * Whether the session's turn was put back before it ran, twice running: the turn count is as it
   * was. Once may be a note landing as it started, so it is tried again at once. A busy VM would
   * put it back every pass, so after the second it waits a minute.
   */
  function putBack(session: StartableSession) {
    forgetPast(lastStarted)
    const last = lastStarted.get(session.attemptId)
    if (last?.turnCount !== session.turnCount || last.times < 2) {
      return false
    }
    setAside(session, last.until, true)
    return true
  }

  function recordFailure(attemptId: string, step: 'claim' | 'turn', error: unknown) {
    // A stopping worker aborts its own turns.
    if (!signal.aborted) {
      failures.failed(attemptId, { attempt_id: attemptId, step, error })
    }
  }

  /** Says whether the pass goes on to the next session. */
  function claimFailed(session: StartableSession, error: unknown) {
    if (error instanceof SupervisorLockLostError) {
      throw error
    }
    recordFailure(session.attemptId, 'claim', error)
    if (!isBriefDatabaseFailure(error)) {
      setAside(session)
      return true
    }
    // The database is likely down for every session. One that fails so twice running has a
    // trouble of its own, such as a row another transaction keeps locked.
    const key = keyOf(session)
    if (interrupted.has(key)) {
      setAside(session)
      return true
    }
    interrupted.add(key)
    return false
  }

  /** Starts one session's turn, and says whether the pass goes on to the next. */
  async function start(session: StartableSession) {
    const { attemptId } = session
    const claim = steps.claim(session)
    // Tracked from before its claim commits, so a check of held slots never meets a claimed slot
    // whose turn it can't see.
    const turn = turns.track(attemptId, steps.drive(attemptId, claim))
    let started = false
    turn.then(
      () => started && failures.succeeded(attemptId, { attempt_id: attemptId }),
      (error: unknown) => started && recordFailure(attemptId, 'turn', error),
    )
    let claimed: TurnClaim
    try {
      claimed = await claim
    } catch (error) {
      return claimFailed(session, error)
    }
    interrupted.delete(keyOf(session))
    // No slot is free, so none is for the sessions behind it.
    if (claimed === undefined) {
      return false
    }
    started = isStartedTurn(claimed)
    if (started) {
      const last = lastStarted.get(attemptId)
      lastStarted.set(attemptId, {
        turnCount: session.turnCount,
        times: last?.turnCount === session.turnCount ? last.times + 1 : 1,
        until: clock.now() + SET_ASIDE_MS,
      })
    } else if (claimed === 'waiting') {
      setAside(session)
    } else if (claimed === 'cancelled') {
      failures.gone(attemptId)
    }
    return true
  }

  return {
    /**
     * The sessions that can't start now. One put back is left out: it only waits for room, so it
     * still counts as waiting for a slot.
     */
    aside: () => currentAside().filter((entry) => !entry.putBack),

    async pass() {
      const sessions = await steps.read(currentAside())
      for (const session of sessions) {
        if (signal.aborted) {
          return
        }
        if (turns.drivingAttemptIds().has(session.attemptId) || putBack(session)) {
          continue
        }
        if (!(await start(session))) {
          return
        }
      }
    },
  }
}
