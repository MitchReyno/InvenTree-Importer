import * as fs from 'node:fs/promises'
import timersPromises from 'node:timers/promises'
import { syncBuiltinESMExports } from 'node:module'
import type { TestContext } from 'node:test'
import type { JournalFiles } from '#/agents/shared-vm/journal.ts'

export { detailClock, ioSettled } from './held-clock.ts'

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
