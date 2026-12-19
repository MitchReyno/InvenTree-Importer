import { addAbortListener } from 'node:events'
import { IntakeError } from '#/errors/intake-error.ts'

/** Options for scheduling a timer through `Clock.after`. */
export interface AfterOptions {
  /** When true, unreferences the underlying timer so it does not keep the event loop alive. */
  readonly unref?: boolean
}

/**
 * Time for code that reads it, behind one interface so tests control it. `now` is monotonic
 * milliseconds for intervals and deadlines, not a date: a wall clock stepping back can't stretch a
 * wait. The wall readings are for stamps and for times another process or a later run compares.
 * Code reads `clock`; entry points install `systemClock` through `time/install.ts`.
 */
export interface Clock {
  /** Monotonic milliseconds; only differences between readings mean anything. */
  now(): number
  /** Wall time as a date. */
  wallNow(): Date
  /** Wall time as milliseconds since the epoch. */
  epochMs(): number
  /** Calls `fire` once, `ms` from now. Returns a function that cancels it if it hasn't fired. */
  after(ms: number, fire: () => void, options?: AfterOptions): () => void
}

/** The real clock. Each member reads its global when called, so a test's mock of one applies. */
export const systemClock: Clock = {
  now: () => performance.now(),
  wallNow: () => new Date(),
  epochMs: () => Date.now(),
  after(ms, fire, options) {
    const timer = setTimeout(fire, ms)
    if (options?.unref) {
      timer.unref()
    }
    return () => clearTimeout(timer)
  },
}

let installed: { clock: Clock } | undefined

/** When this process started, on the wall clock. Entry points pass it to code that records it. */
export function processStartedAt(): Date {
  return new Date(performance.timeOrigin)
}

/**
 * Installs the process's clock and returns the function that removes it. There is no default: a
 * process or test that installs none fails at its first read, not silently on real time.
 */
export function installClock(next: Clock): () => void {
  if (installed) {
    throw new Error('clock_already_installed')
  }
  const mine = { clock: next }
  installed = mine
  return () => {
    if (installed === mine) {
      installed = undefined
    }
  }
}

function current(): Clock {
  if (!installed) {
    throw new Error('clock_not_installed')
  }
  return installed.clock
}

/** The process's clock. Each member reads whichever clock is installed when it is called. */
export const clock: Clock = {
  now: () => current().now(),
  wallNow: () => current().wallNow(),
  epochMs: () => current().epochMs(),
  after: (ms, fire, options) => current().after(ms, fire, options),
}

/** Options for `sleep`. */
export interface SleepOptions extends AfterOptions {
  readonly signal?: AbortSignal
}

class AbortError extends IntakeError {
  readonly code = 'ABORT_ERR'

  constructor(cause: unknown) {
    super('The operation was aborted', { cause })
    this.name = 'AbortError'
  }
}

/**
 * Waits `ms` on the process clock. Rejects with an `AbortError` (`code: 'ABORT_ERR'`, `cause`) if
 * `options.signal` is already aborted or aborts before the timer fires, matching `timers/promises`.
 */
export function sleep(ms: number, options?: SleepOptions): Promise<void> {
  const signal = options?.signal
  if (signal?.aborted) {
    return Promise.reject(new AbortError(signal.reason))
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false
    let abortSubscription: Disposable | undefined
    let cancelTimer: (() => void) | undefined

    const finish = () => {
      if (settled) {
        return false
      }
      settled = true
      abortSubscription?.[Symbol.dispose]()
      abortSubscription = undefined
      return true
    }

    const cancelOnce = () => {
      const cancel = cancelTimer
      cancelTimer = undefined
      cancel?.()
    }

    const onAbort = () => {
      if (!finish()) {
        return
      }
      cancelOnce()
      reject(new AbortError(signal?.reason))
    }

    const cancel = clock.after(
      ms,
      () => {
        if (signal?.aborted) {
          onAbort()
          return
        }
        if (!finish()) {
          return
        }
        cancelTimer = undefined
        resolve()
      },
      options?.unref === undefined ? undefined : { unref: options.unref },
    )
    if (settled) {
      cancel()
    } else if (signal?.aborted) {
      cancelTimer = cancel
      onAbort()
    } else {
      cancelTimer = cancel
      if (signal) {
        abortSubscription = addAbortListener(signal, onAbort)
      }
    }
  })
}

/**
 * Calls `fire` repeatedly on the process clock, clamping intervals below 1 ms and rearming from
 * each tick's actual start time with `Math.ceil` rounding (matching Node's `setInterval` cadence).
 */
export function every(ms: number, fire: () => void, options?: AfterOptions): () => void {
  const period = Number.isFinite(ms) && ms >= 1 ? ms : 1
  let stopped = false
  let generation = 0
  let cancelTimer: (() => void) | undefined

  const schedule = (delayMs: number) => {
    generation += 1
    const id = generation
    const cancel = clock.after(delayMs, tick, options)
    if (stopped || generation !== id) {
      cancel()
    } else {
      cancelTimer = cancel
    }
  }

  const tick = () => {
    if (stopped) {
      return
    }
    cancelTimer = undefined
    const started = clock.now()
    try {
      fire()
    } finally {
      if (!stopped) {
        const nextDelay = Math.ceil(Math.max(0, started + period - clock.now()))
        schedule(nextDelay)
      }
    }
  }

  const stop = () => {
    stopped = true
    const cancel = cancelTimer
    cancelTimer = undefined
    cancel?.()
  }

  try {
    schedule(period)
  } catch (error) {
    stop()
    throw error
  }
  return stop
}

/** Options for `timeoutSignal`. */
export interface TimeoutSignalOptions extends AfterOptions {
  readonly signal?: AbortSignal
}

/** A clock-driven timeout signal and the function that clears its underlying timer. */
export interface TimeoutSignalHandle {
  readonly signal: AbortSignal
  readonly cancel: () => void
}

/**
 * Returns an `AbortSignal` that aborts with a `TimeoutError` after `ms` on the process clock.
 * Defaults `unref` to `true`, matching `AbortSignal.timeout`. Callers must invoke `cancel()` once
 * the guarded operation completes so no timer stays registered.
 */
export function timeoutSignal(ms: number, options?: TimeoutSignalOptions): TimeoutSignalHandle {
  const parent = options?.signal
  if (parent?.aborted) {
    return {
      signal: AbortSignal.any([parent]),
      cancel: () => undefined,
    }
  }
  const controller = new AbortController()
  // Compose before scheduling so synchronous fire-then-abort or abort-then-fire preserves whichever
  // happened first as the composite signal's abort reason.
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal
  const unref = options?.unref ?? true
  let settled = false
  let abortSubscription: Disposable | undefined
  let cancelTimer: (() => void) | undefined

  const cancelOnce = () => {
    const cancel = cancelTimer
    cancelTimer = undefined
    cancel?.()
  }

  const onParentAbort = () => {
    settled = true
    abortSubscription?.[Symbol.dispose]()
    abortSubscription = undefined
    cancelOnce()
  }

  const cancel = clock.after(
    ms,
    () => {
      if (parent?.aborted) {
        onParentAbort()
        return
      }
      settled = true
      cancelTimer = undefined
      abortSubscription?.[Symbol.dispose]()
      abortSubscription = undefined
      controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    },
    { unref },
  )
  if (settled) {
    cancel()
  } else if (parent?.aborted) {
    cancelTimer = cancel
    onParentAbort()
  } else {
    cancelTimer = cancel
    if (parent) {
      abortSubscription = addAbortListener(parent, onParentAbort)
    }
  }
  return {
    signal,
    cancel: () => {
      settled = true
      abortSubscription?.[Symbol.dispose]()
      abortSubscription = undefined
      cancelOnce()
    },
  }
}

/**
 * Fires `onExpire` once `clock.now() >= deadline`, rounding waits up with `Math.ceil` and
 * rearming if a timer fires early. Returns a cancel function.
 */
export function armDeadline(deadline: number, onExpire: () => void, unref: boolean): () => void {
  let cancel: (() => void) | undefined
  let cancelled = false

  const schedule = () => {
    if (cancelled) {
      return
    }
    const remaining = deadline - clock.now()
    if (remaining <= 0) {
      onExpire()
      return
    }
    cancel = clock.after(
      Math.ceil(remaining),
      () => {
        cancel = undefined
        schedule()
      },
      { unref },
    )
  }

  schedule()
  return () => {
    cancelled = true
    cancel?.()
    cancel = undefined
  }
}
