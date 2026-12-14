import type { TestContext } from 'node:test'

// Taken when this module loads, before any test mocks the timers: teardown keeps real time.
const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout
const realSetImmediate = globalThis.setImmediate

/** How long teardown waits for started operations, before and after closing sockets. */
const JOIN_MS = { beforeClose: 2_000, afterClose: 10_000 }

/**
 * One test's ownership of everything it starts, holds and opens, torn down on every path in one
 * fixed order: release every gate and held callback, join every started operation (bounded),
 * close every socket, join again, then dispose every resource, newest first. A join ends only
 * when nothing is pending after a full event-loop turn, so work an operation starts as it
 * settles, such as a close after a late read, is joined too.
 *
 * Create it first in the test, so its teardown runs before any `t.after` registered later, such
 * as a temporary directory's removal.
 */
export function testScope(
  t: Pick<TestContext, 'after'>,
  { joinMs = JOIN_MS }: { joinMs?: typeof JOIN_MS } = {},
) {
  const releases: (() => void)[] = []
  const pending = new Set<Promise<unknown>>()
  const sockets: { destroy(): void }[] = []
  const resources: (() => unknown)[] = []

  /** Settles once nothing is pending, rechecked after a turn in which settled work can start more. */
  const allJoined = async (bound: { passed: boolean }) => {
    while (!bound.passed) {
      await Promise.allSettled([...pending])
      await new Promise((resolve) => realSetImmediate(resolve))
      if (pending.size === 0) {
        return true
      }
    }
    return false
  }
  const joinedWithin = async (ms: number) => {
    const bound = { passed: false }
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<false>((resolve) => (timer = realSetTimeout(() => resolve(false), ms)))
    // A join that loses the race stops at its next check rather than polling on.
    const joined = await Promise.race([allJoined(bound), late])
    bound.passed = true
    realClearTimeout(timer)
    return joined
  }

  t.after(async () => {
    for (const release of releases) {
      release()
    }
    await joinedWithin(joinMs.beforeClose)
    for (const socket of sockets) {
      socket.destroy()
    }
    // Joined again even after a clean first join: a closed socket can end work, or start more.
    const joined = await joinedWithin(joinMs.afterClose)
    const failures: unknown[] = []
    for (const dispose of resources.reverse()) {
      try {
        await dispose()
      } catch (error) {
        failures.push(error)
      }
    }
    if (!joined) {
      failures.unshift(new Error('test_scope_unjoined: an operation outlived its released gates'))
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `test_scope_teardown_failed: ${failures.length}`)
    }
  })

  return {
    /** A gate whose release is sticky: it opens once, whether released before or after a wait. */
    gate() {
      let open = () => {}
      const held = new Promise<void>((resolve) => (open = resolve))
      let released = false
      const release = () => {
        if (!released) {
          released = true
          open()
        }
      }
      releases.push(release)
      return { held, release }
    },
    /** Runs `release` in teardown's first step, with the gates. It must be safe to call twice. */
    onRelease(release: () => void) {
      releases.push(release)
    },
    /** Aborts `controller` in teardown's first step, so a wait it ends cannot outlive the test. */
    onAbort<C extends AbortController>(controller: C): C {
      releases.push(() => controller.abort())
      return controller
    },
    /** Observes `work` at once, so a rejection is never unhandled, and joins it in teardown. */
    start<T>(work: Promise<T>): Promise<T> {
      const settled: Promise<unknown> = work.then(
        () => pending.delete(settled),
        () => pending.delete(settled),
      )
      pending.add(settled)
      return work
    },
    /** Closed after the first join, so an operation ended only by its connection can finish. */
    socket<S extends { destroy(): void }>(socket: S): S {
      sockets.push(socket)
      return socket
    },
    /** Disposed last, newest first: a database, a bridge, a directory. */
    resource(dispose: () => unknown) {
      resources.push(dispose)
    },
  }
}

export type TestScope = ReturnType<typeof testScope>
