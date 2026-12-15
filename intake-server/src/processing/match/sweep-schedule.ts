import { failureRun } from '#/events/failure-run.ts'
import type { EventLog } from '#/events/log.ts'
import type { Clock } from '#/time/clock.ts'

/** The least time between the starts of two passes, and the poll interval without a listener. */
export const MATCH_SWEEP_GAP_MS = 1000

/**
 * The longest a quiet sweep waits for a notification before passing anyway, and how often it tries
 * to listen again after losing its listener. A backstop: notifications are not expected to go
 * missing while the connection stays up.
 */
export const MATCH_SWEEP_FALLBACK_MS = 15_000

/** What one pass tells the scheduler about when the next is owed. */
export type SweepPassResult = {
  /** The pass failed or its drift page was full: the next one runs at the gap. */
  hurry: boolean
  /** Milliseconds until the earliest unsettled request is due: 0 when one is due now, none with none. */
  retryInMs: number | undefined
}

export type SweepPass = () => Promise<SweepPassResult>

/** A held subscription to commit notifications. */
export type CommitSubscription = { close(): Promise<void> }

/**
 * Subscribes to commit notifications. It rejects if it cannot listen within its deadline or
 * `signal` aborts, and after resolving calls `lost` at most once, when the connection fails,
 * having released it.
 */
export type SubscribeToCommits = (handlers: {
  notified: () => void
  lost: (error: unknown) => void
  signal: AbortSignal
}) => Promise<CommitSubscription>

type Listening = 'pending' | 'up' | 'down'

/**
 * Runs sweep passes one at a time: at start, when a commit is notified, when the earliest failed
 * request comes due, and at the fallback; every gap while it cannot listen. Passes start at least
 * a gap apart, and a notification during a pass runs another after it.
 */
export function scheduleSweep(
  pass: SweepPass,
  subscribe: SubscribeToCommits,
  _log: EventLog,
  clock: Clock,
) {
  const listen = failureRun(undefined, {
    failed: 'match_listen_failed',
    recovered: 'match_listen_recovered',
  })
  let stopped = false
  const stopping = new AbortController()
  let running: Promise<void> | undefined
  let dirty = false
  let lastStart = Number.NEGATIVE_INFINITY
  let cancelTimer: (() => void) | undefined
  let timerAt = Number.POSITIVE_INFINITY
  let listening: Listening = 'pending'
  let subscription: CommitSubscription | undefined
  let attempt: Promise<void> | undefined
  let listenAgainAt = Number.POSITIVE_INFINITY

  /** Sets the one timer to the earlier of its time and `at`, never less than a gap after a start. */
  const wakeAt = (at: number) => {
    if (stopped) {
      return
    }
    const due = Math.max(at, lastStart + MATCH_SWEEP_GAP_MS)
    if (cancelTimer && timerAt <= due) {
      return
    }
    cancelTimer?.()
    timerAt = due
    cancelTimer = clock.after(Math.max(0, Math.ceil(due - clock.now())), fire)
  }

  const fire = () => {
    const due = timerAt
    cancelTimer = undefined
    timerAt = Number.POSITIVE_INFINITY
    // A timer may fire a fraction of a millisecond early.
    if (clock.now() < due) {
      wakeAt(due)
      return
    }
    start()
  }

  const start = () => {
    if (stopped) {
      return
    }
    if (running) {
      dirty = true
      return
    }
    dirty = false
    lastStart = clock.now()
    running = runPass().finally(() => {
      running = undefined
    })
  }

  const runPass = async () => {
    let result: SweepPassResult
    try {
      result = await pass()
    } catch {
      // A pass reports its own failures; one that escapes is treated as a failed pass.
      result = { hurry: true, retryInMs: undefined }
    }
    afterPass(result)
  }

  const afterPass = (result: SweepPassResult) => {
    if (stopped) {
      return
    }
    const now = clock.now()
    if (listening === 'down' && now >= listenAgainAt) {
      listenAgain()
    }
    const polling = listening !== 'up'
    if (polling || dirty || result.hurry) {
      wakeAt(now)
      return
    }
    const retryAt =
      result.retryInMs === undefined ? Number.POSITIVE_INFINITY : now + result.retryInMs
    wakeAt(Math.min(now + MATCH_SWEEP_FALLBACK_MS, retryAt))
  }

  const notified = () => {
    if (stopped) {
      return
    }
    if (running) {
      dirty = true
      return
    }
    wakeAt(clock.now())
  }

  const listenFailed = (error: unknown) => {
    listening = 'down'
    listen.failed({ error })
    listenAgainAt = clock.now() + MATCH_SWEEP_FALLBACK_MS
    wakeAt(clock.now())
  }

  const lost = (error: unknown) => {
    if (stopped) {
      return
    }
    subscription = undefined
    listenFailed(error)
  }

  /** One tracked subscribe attempt at a time; the scheduler never waits for it. */
  const listenAgain = () => {
    if (attempt || stopped) {
      return
    }
    attempt = subscribeOnce().finally(() => {
      attempt = undefined
    })
  }

  const subscribeOnce = async () => {
    let made: CommitSubscription
    try {
      made = await subscribe({ notified, lost, signal: stopping.signal })
    } catch (error) {
      if (!stopped) {
        listenFailed(error)
      }
      return
    }
    if (stopped) {
      await made.close()
      return
    }
    subscription = made
    listening = 'up'
    listen.succeeded()
    // Catch up on whatever committed before the subscription.
    wakeAt(clock.now())
  }

  listenAgain()
  start()

  return {
    /** Stops waking, aborts any subscribe attempt, waits for it and the running pass, and unlistens. */
    async stop() {
      stopped = true
      stopping.abort()
      cancelTimer?.()
      cancelTimer = undefined
      await attempt
      await running
      const held = subscription
      subscription = undefined
      await held?.close()
    },
  }
}
