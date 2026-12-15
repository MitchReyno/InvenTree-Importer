type Cleanup = () => unknown

/** Where a test's cleanup is registered. */
export type TestCleanup = { after: (fn: Cleanup) => void }

/** A test context of either runner, as far as registering cleanup goes. */
export type TestHooks = {
  after?: (fn: Cleanup) => void
  onTestFinished?: (fn: () => void | Promise<void>) => void
}

const registered = new WeakMap<object, Cleanup[]>()

/**
 * Registers cleanup with either runner's test context, with the built-in runner's behaviour: the
 * hooks run in the order they were registered, and one that throws stops the rest. Vitest runs
 * `onTestFinished` hooks last-registered first, so there every hook registered through here
 * shares one Vitest hook, which runs them in order.
 */
export function testCleanup(t: TestHooks): TestCleanup {
  const { after, onTestFinished } = t
  if (!onTestFinished) {
    if (!after) {
      throw new Error('test_cleanup_context: neither after nor onTestFinished')
    }
    return { after: (fn) => after.call(t, fn) }
  }
  let hooks = registered.get(t)
  if (!hooks) {
    const inOrder: Cleanup[] = []
    hooks = inOrder
    registered.set(t, inOrder)
    onTestFinished.call(t, async () => {
      // Vitest reuses the context for a retry and drops this hook, so the next attempt starts over.
      registered.delete(t)
      for (const hook of inOrder) {
        await hook()
      }
    })
  }
  const list = hooks
  return {
    after(fn) {
      list.push(fn)
    },
  }
}
