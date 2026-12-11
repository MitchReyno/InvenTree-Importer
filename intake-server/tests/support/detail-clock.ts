import * as fs from 'node:fs/promises'
import timersPromises from 'node:timers/promises'
import { syncBuiltinESMExports } from 'node:module'
import type { TestContext } from 'node:test'
import type { JournalFiles } from '#/agents/shared-vm/journal.ts'
import type { TestScope } from './test-scope.ts'

export { detailClock, ioSettled } from './held-clock.ts'

// Taken when this module loads, before any test mocks the timers.
const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout

/** How long a test waits for a detail record its turn didn't wait for. */
export const PUBLICATION_WAIT_MS = 5_000

/** How long a test waits for a reader to arm its poll. */
export const POLL_WAIT_MS = 5_000

type FileHandle = Awaited<ReturnType<typeof fs.open>>

/**
 * `base`'s journal file operations, each started through `scope`. An opened file is joined from
 * its open until its close settles, so a read or publication is owned whole from its start: no
 * handle, and no file operation, outlives the test or its directory.
 */
export function scopedFiles(scope: TestScope, base: JournalFiles = fs): JournalFiles {
  const handle = (opened: FileHandle, closed: () => void): FileHandle =>
    Object.assign(Object.create(opened) as FileHandle, {
      writeFile: (...args: Parameters<FileHandle['writeFile']>) =>
        scope.start(opened.writeFile(...args)),
      sync: () => scope.start(opened.sync()),
      close: () => scope.start(opened.close().finally(closed)),
      readFile: (...args: Parameters<FileHandle['readFile']>) =>
        scope.start(opened.readFile(...args)),
      read: (...args: Parameters<FileHandle['read']>) => scope.start(opened.read(...args)),
    })
  return {
    open: (file, flags, mode) => {
      let closed = () => {}
      const lifetime = new Promise<void>((resolve) => (closed = resolve))
      const opening = base.open(file, flags, mode)
      // A failed open has no handle to close.
      scope.start(opening.then(() => lifetime))
      return scope.start(opening).then((opened) => handle(opened, closed))
    },
    rename: (from, to) => scope.start(base.rename(from, to)),
    unlink: (path) => scope.start(base.unlink(path)),
  }
}

/**
 * The guest's journal file operations, owned by `scope`, with `published(ms)` resolving once a
 * detail record has been renamed to its final name, where a probe or replay can read it: a
 * barrier for a test whose turn didn't wait for its record, as one from an older coordinator
 * doesn't. A record that never appears fails the wait with `detail_record_not_published`.
 */
export function publicationBarrier(scope: TestScope) {
  let resolve = () => {}
  const renamed = new Promise<void>((settle) => (resolve = settle))
  const scoped = scopedFiles(scope)
  const files: JournalFiles = {
    ...scoped,
    rename: async (from, to) => {
      await scoped.rename(from, to)
      if (String(to).endsWith('.detail')) {
        resolve()
      }
    },
  }
  const published = async (ms = PUBLICATION_WAIT_MS) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const missing = new Promise<never>((_, reject) => {
      timer = realSetTimeout(
        () =>
          reject(new Error(`detail_record_not_published: no record at its final name in ${ms} ms`)),
        ms,
      )
    })
    try {
      await Promise.race([renamed, missing])
    } finally {
      realClearTimeout(timer)
    }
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
 * Holds the journal probe's poll (`entryWait`'s wait between reads of an incomplete entry, in
 * `awaitRecordedEnd`) to the test: each poll registers here and resolves only when `fire` runs, or rejects
 * when its signal ends, so a test gates on the poll actually being armed, not on event-loop turns.
 * Every other `timers/promises` wait keeps real time, and so does every poll once `scope` is
 * released. Wait with `armedBefore`, which also fails when the reader settles without polling.
 */
export function pollClock(t: TestContext, scope: Pick<TestScope, 'onRelease'>) {
  const original = timersPromises.setTimeout
  let released = false
  const pending = new Set<() => void>()
  const waiters: { count: number; resolve: () => void }[] = []
  const cancels = new Set<() => void>()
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
    /**
     * Resolves once `count` polls have been armed in all, and rejects if `reader` settles first,
     * if `ms` pass first, or if the scope is released first: a reader that answers or gives up
     * without polling fails the wait at once instead of leaving it pending.
     */
    async armedBefore(count: number, reader: Promise<unknown>, ms = POLL_WAIT_MS): Promise<void> {
      let timer: ReturnType<typeof setTimeout> | undefined
      let cancel = () => {}
      const failed = new Promise<never>((_, reject) => {
        timer = realSetTimeout(
          () => reject(new Error(`poll_not_armed: ${polls.count} of ${count} polls in ${ms} ms`)),
          ms,
        )
        cancel = () => reject(new Error('test_scope_cancelled: the poll wait was released'))
        cancels.add(cancel)
        reader.then(
          () => reject(new Error('poll_not_armed: the reader answered without polling')),
          // The reader's error is the cause, not the message, so a test matching it still fails.
          (error: unknown) =>
            reject(
              new Error('poll_not_armed: the reader failed without polling', { cause: error }),
            ),
        )
      })
      try {
        await Promise.race([polls.armed(count), failed])
      } finally {
        realClearTimeout(timer)
        cancels.delete(cancel)
      }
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
    const stack = new Error().stack ?? ''
    if (released || !['entryWait', 'awaitRecordedEnd'].some((name) => stack.includes(name))) {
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
  // Teardown's first step lets every held poll go, and later ones keep real time.
  scope.onRelease(() => {
    released = true
    for (const cancel of cancels) {
      cancel()
    }
    polls.fire()
  })
  t.after(() => {
    timersPromises.setTimeout = original
    syncBuiltinESMExports()
  })
  return polls
}
