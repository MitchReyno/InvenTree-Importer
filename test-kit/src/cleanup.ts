type Cleanup = () => unknown

/** Where a test's cleanup is registered. */
export type TestCleanup = { after: (fn: Cleanup) => void }

/**
 * A test context of either runner, as far as registering cleanup goes. `after` takes async hooks
 * only, so the `own` of `ownedResources` fits as one: `{ after: own }`.
 */
export type TestHooks = {
  after?: (fn: () => Promise<void>) => void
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
    // Either taker awaits what a hook returns, so one that returns no promise fits too.
    return { after: (fn) => after.call(t, fn as () => Promise<void>) }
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

/**
 * Runs `work` with somewhere to register cleanup, then runs that cleanup in the order it was
 * registered, whether `work` returned or threw. For a step inside one test that owns resources of
 * its own, where the built-in runner had a subtest; Vitest cannot start a test from a running one.
 * When `work` and its cleanup both fail, the error carries both, with `work`'s as its cause.
 */
export async function cleanupScope<T>(work: (t: TestCleanup) => Promise<T>): Promise<T> {
  const hooks: Cleanup[] = []

  const cleanUp = async () => {
    for (const hook of hooks) {
      await hook()
    }
  }

  let result: T
  try {
    result = await work({
      after(fn) {
        hooks.push(fn)
      },
    })
  } catch (failure) {
    try {
      await cleanUp()
    } catch (cleanupFailure) {
      throw new AggregateError(
        [failure, cleanupFailure],
        'cleanup_scope_failed: the work failed, and then its cleanup did',
        { cause: failure },
      )
    }
    throw failure
  }
  await cleanUp()
  return result
}

/**
 * A named step of one test, where the built-in runner had a subtest. It runs in a `cleanupScope`,
 * and a failure names the step, with the step's own error as its cause. The test stops at the
 * first step that fails.
 */
export async function testStep<T>(name: string, work: (t: TestCleanup) => Promise<T>): Promise<T> {
  try {
    return await cleanupScope(work)
  } catch (error) {
    throw new Error(`test_step_failed: ${name}`, { cause: error })
  }
}
