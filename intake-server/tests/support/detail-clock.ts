import * as fs from 'node:fs/promises'
import timersPromises from 'node:timers/promises'
import { syncBuiltinESMExports } from 'node:module'
import type { TestContext } from 'node:test'
import type { JournalFiles } from '#/agents/shared-vm/journal.ts'

interface DetailTimer {
  at: number
  run: () => void
  done: boolean
}

/**
 * One controlled clock for tests of a turn's optional detail I/O (`journal.ts`, `settledBy`):
 * `performance.now()`, which every detail deadline reads, stands still until the test moves it,
 * and the timers `settledBy` arms run only when `advance` reaches them. Every other timer, the
 * bridge's and the file system's included, keeps real time, and file bytes and framing stay real,
 * so a detail wait or read ends by its I/O unless the test advances the clock past its deadline.
 */
export function detailClock(
  t: TestContext,
  {
    start = 1_000_000,
    trailerTimers = false,
  }: {
    start?: number
    /**
     * Also holds the raw-output trailer's timers to the clock: the guest's `RawOutputSink.take`,
     * the coordinator's `awaitTrailer` and its source's cutoff expiry (`trailerSource`), so real
     * frames decide a trailer's fate, not a live timer racing a loaded runner.
     */
    trailerTimers?: boolean
  } = {},
) {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const timers = new Set<DetailTimer>()
  const delays: number[] = []
  const waiters: { count: number; resolve: () => void }[] = []
  let step = 0

  const clock = {
    now: start,
    /** The delay of each detail timer armed, in order. */
    delays,
    /**
     * Each trailer timer armed, with `trailerTimers`, by origin: the coordinator's `awaitTrailer`,
     * the guest's `RawOutputSink.take` (called from `serveGuestTurn`), or any other `take`.
     */
    trailerTimers: [] as {
      origin: 'awaitTrailer' | 'trailerSource' | 'guest take' | 'other take'
      ms: number
    }[],
    /** Resolves once `count` detail timers have been armed in all. */
    armed(count = 1) {
      return new Promise<void>((resolve) => {
        if (delays.length >= count) {
          resolve()
        } else {
          waiters.push({ count, resolve })
        }
      })
    },
    /** Moves the clock on by `ms`, running each detail timer that falls due. */
    advance(ms: number) {
      clock.now += ms
      for (const timer of [...timers]) {
        if (!timer.done && timer.at <= clock.now) {
          timer.done = true
          timers.delete(timer)
          timer.run()
        }
      }
    },
    /** Moves the clock on by `ms` just after its next reading, as a pause there would. */
    stepAfterNextRead(ms: number) {
      step = ms
    },
  }

  t.mock.method(performance, 'now', () => {
    const value = clock.now
    clock.now += step
    step = 0
    return value
  })
  t.mock.method(globalThis, 'setTimeout', ((
    callback: (...args: unknown[]) => void,
    ms?: number,
    ...rest: unknown[]
  ) => {
    const stack = new Error().stack ?? ''
    const trailer =
      trailerTimers &&
      ['awaitTrailer', 'trailerSource', 'RawOutputSink.take'].some((name) => stack.includes(name))
    if (trailer) {
      const timer: DetailTimer = {
        at: clock.now + (ms ?? 0),
        run: () => callback(...rest),
        done: false,
      }
      timers.add(timer)
      const origin = stack.includes('awaitTrailer')
        ? 'awaitTrailer'
        : stack.includes('trailerSource')
          ? 'trailerSource'
          : stack.includes('serveGuestTurn')
            ? 'guest take'
            : 'other take'
      clock.trailerTimers.push({ origin, ms: ms ?? 0 })
      return heldTimer(timer)
    }
    if (!stack.includes('settledBy')) {
      return realSetTimeout(callback, ms, ...rest)
    }
    const timer: DetailTimer = {
      at: clock.now + (ms ?? 0),
      run: () => callback(...rest),
      done: false,
    }
    timers.add(timer)
    delays.push(ms ?? 0)
    for (const waiter of waiters.filter(({ count }) => delays.length >= count)) {
      waiters.splice(waiters.indexOf(waiter), 1)
      waiter.resolve()
    }
    return heldTimer(timer)
  }) as typeof setTimeout)
  t.mock.method(globalThis, 'clearTimeout', ((handle?: unknown) => {
    if (timers.has(handle as DetailTimer)) {
      ;(handle as DetailTimer).done = true
      timers.delete(handle as DetailTimer)
      return
    }
    realClearTimeout(handle as Parameters<typeof clearTimeout>[0])
  }) as typeof clearTimeout)
  return clock
}

/** A held timer as callers use one: `unref` and `ref` are no-ops, since it never keeps a process up. */
function heldTimer(timer: DetailTimer) {
  const handle = Object.assign(timer, {
    unref: () => handle,
    ref: () => handle,
    hasRef: () => false,
  })
  return handle as unknown as ReturnType<typeof setTimeout>
}

/** Lets pending file and socket I/O and the callbacks after it run, without moving the clock. */
export async function ioSettled() {
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

/**
 * The guest's journal file operations, with `published` resolving once a detail record has been
 * renamed to its final name, where a probe or replay can read it: a barrier for a test whose
 * turn didn't wait for its record, as one from an older coordinator doesn't.
 */
export function publicationBarrier() {
  let resolve = () => {}
  const published = new Promise<void>((settle) => (resolve = settle))
  const files: JournalFiles = {
    ...fs,
    rename: async (from, to) => {
      await fs.rename(from, to)
      if (String(to).endsWith('.detail')) {
        resolve()
      }
    },
  }
  return { files, published }
}

/**
 * `files` that note each read of the journal entry at `path`: `sawIncomplete` resolves once a
 * reader has read it without an outcome line, and `reads` counts the reads.
 */
export function watchingEntry(path: string, files: JournalFiles = fs) {
  let release = () => {}
  const state = {
    reads: 0,
    sawIncomplete: new Promise<void>((resolve) => (release = resolve)),
  }
  const watched: JournalFiles = {
    ...files,
    open: async (file, flags, mode) => {
      const handle = await files.open(file, flags, mode)
      if (String(file) !== path || flags !== 'r') {
        return handle
      }
      return Object.assign(Object.create(handle), {
        readFile: async (...args: Parameters<typeof handle.readFile>) => {
          const text = String(await handle.readFile(...args))
          state.reads += 1
          if (!/\n[a-z_]+\n$/.test(text)) {
            release()
          }
          return text
        },
      })
    },
  }
  return { files: watched, state }
}

/**
 * Holds the journal probe's poll (`awaitRecordedEnd`'s wait between reads of an incomplete
 * entry) to the test: each poll registers here and resolves only when `fire` runs, or rejects
 * when its signal ends, so a test gates on the poll actually being armed, not on event-loop turns.
 * Every other `timers/promises` wait keeps real time.
 */
export function pollClock(t: TestContext) {
  const original = timersPromises.setTimeout
  const pending = new Set<() => void>()
  const waiters: { count: number; resolve: () => void }[] = []
  const polls = {
    /** How many polls have been armed in all. */
    count: 0,
    /** Resolves once `count` polls have been armed in all. */
    armed(count?: number): Promise<void> {
      const target = count ?? polls.count + 1
      return new Promise<void>((resolve) => {
        if (polls.count >= target) {
          resolve()
        } else {
          waiters.push({ count: target, resolve })
        }
      })
    },
    /** Ends every poll armed so far, so its reader reads the entry again. */
    fire() {
      for (const run of [...pending]) {
        pending.delete(run)
        run()
      }
    },
  }
  t.mock.method(timersPromises, 'setTimeout', ((
    ms?: number,
    value?: unknown,
    options?: { signal?: AbortSignal },
  ) => {
    if (!new Error().stack?.includes('awaitRecordedEnd')) {
      return original(ms, value, options)
    }
    return new Promise<unknown>((resolve, reject) => {
      const signal = options?.signal
      const end = () => {
        pending.delete(run)
        reject(signal?.reason ?? new Error('aborted'))
      }
      const run = () => {
        signal?.removeEventListener('abort', end)
        resolve(value)
      }
      if (signal?.aborted) {
        reject(signal.reason)
        return
      }
      signal?.addEventListener('abort', end, { once: true })
      pending.add(run)
      polls.count += 1
      for (const waiter of waiters.filter(({ count }) => polls.count >= count)) {
        waiters.splice(waiters.indexOf(waiter), 1)
        waiter.resolve()
      }
    })
  }) as typeof timersPromises.setTimeout)
  syncBuiltinESMExports()
  t.after(() => {
    timersPromises.setTimeout = original
    syncBuiltinESMExports()
  })
  return polls
}
