import * as fs from 'node:fs/promises'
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
     * Also holds the raw-output trailer's timers to the clock: the guest's `RawOutputSink.take`
     * and the coordinator's `awaitTrailer`, so real frames decide a trailer's fate, not a live
     * 500 ms timer racing a loaded runner.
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
    /** The delay of each trailer timer armed, with `trailerTimers`. */
    trailerDelays: [] as number[],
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
      trailerTimers && (stack.includes('awaitTrailer') || stack.includes('RawOutputSink.take'))
    if (trailer) {
      const timer: DetailTimer = {
        at: clock.now + (ms ?? 0),
        run: () => callback(...rest),
        done: false,
      }
      timers.add(timer)
      clock.trailerDelays.push(ms ?? 0)
      return timer as unknown as ReturnType<typeof setTimeout>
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
    return timer as unknown as ReturnType<typeof setTimeout>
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
