// The Vitest runner for every project of every package. It does four things:
//
// - It gives the placement guard's file verdict after everything Vitest runs for the file: hooks,
//   `beforeAll` cleanups, file-scoped fixture teardown and `aroundAll`. A file that recorded a
//   violation fails, whatever caught it. Worker-scoped fixtures tear down after the runner's last
//   hook, so the static check rejects them in guarded files. It acts only where the guard is on.
// - It restores stubbed globals, stubbed environment variables and spies when a test has finished
//   all of its own teardown: after `afterEach`, fixture disposal, `onTestFinished` and the end of
//   `aroundEach`, so cleanup still sees the test's stubs and no stub outlives its test.
// - It ends a fake clock a file left on, so none reaches a file that shares its environment.
// - It refuses concurrent cases, which would undo each other's stubs.
//
// A project turns on more rules through `test.env`. `TEST_RUNNER_NODE_PACKAGE` (node-projects.cjs)
// is for projects that run one file per process: fake timers are undone with the other
// restoration, and the guard stays on after the verdict, so an exit listener is still refused.
// `TEST_RUNNER_ONE_SUITE` fails a case that sits outside every `describe`.
import { TestRunner, vi } from 'vitest'

import { deactivate, fileVerdict, fileViolations, seal } from './guard.mjs'

function failFile(file, messages) {
  file.result ??= {}
  file.result.state = 'fail'
  file.result.errors = [...(file.result.errors ?? []), new Error(messages.join('\n'))]
}

// Every property a stub or spy touches is put back as it was before the first touch. Vitest's
// own restoration replays each registry in turn, so overlapping stubs and spies on one property
// (a spy on a stubbed global, a getter spy and a setter spy) can leave a mock behind.
// TODO(#637): a spy on a frozen prototype's method, and `vi.stubEnv` while `process` is stubbed, are not put back.
const originals = new Map()

function remember(target, key) {
  if ((typeof target !== 'object' && typeof target !== 'function') || target === null) {
    return
  }
  const keys = originals.get(target) ?? new Map()
  originals.set(target, keys)
  // `0` and `'0'` name one property.
  const name = typeof key === 'symbol' ? key : String(key)
  if (!keys.has(name)) {
    keys.set(name, Object.getOwnPropertyDescriptor(target, name))
  }
}

// TODO(#636): a stub an `aroundEach` hook sets after its test skips outlives that test.
function putBack() {
  for (const [target, keys] of originals) {
    for (const [key, descriptor] of keys) {
      try {
        if (descriptor) {
          Object.defineProperty(target, key, descriptor)
        } else {
          delete target[key]
        }
      } catch {
        // A property Vitest could not replace either is unchanged.
      }
    }
  }
  originals.clear()
}

const stubGlobal = vi.stubGlobal.bind(vi)
vi.stubGlobal = (key, value) => {
  remember(globalThis, key)
  return stubGlobal(key, value)
}
const spyOn = vi.spyOn.bind(vi)
vi.spyOn = (target, key, ...rest) => {
  remember(target, key)
  return spyOn(target, key, ...rest)
}

// The globals a fake clock replaces, as they are before any test. A spy taken on a fake timer
// restores the fake one, even after `vi.useRealTimers()`, so once the clock is off these are
// put back.
const CLOCK_KEYS = [
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
  'queueMicrotask',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
  'Date',
  'performance',
]
const realClock = new Map(
  CLOCK_KEYS.filter((key) => key in globalThis).map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]),
)

function putBackRealClock() {
  if (vi.isFakeTimers()) {
    return
  }
  for (const [key, descriptor] of realClock) {
    if (descriptor && globalThis[key] !== (descriptor.value ?? descriptor.get?.call(globalThis))) {
      try {
        Object.defineProperty(globalThis, key, descriptor)
      } catch {
        // A property that cannot be redefined was not replaced by a clock either.
      }
    }
  }
}

function restore() {
  if (process.env.TEST_RUNNER_NODE_PACKAGE) {
    vi.useRealTimers()
  }
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  putBack()
  putBackRealClock()
}

function concurrentTasks(tasks) {
  return tasks.flatMap((task) => [
    ...(task.concurrent ? [task.name] : []),
    ...concurrentTasks(task.tasks ?? []),
  ])
}

/** The cases under a task that ran to a pass or a failure: a skipped case started nothing. */
function casesRun(task) {
  if (task.type === 'test') {
    return ['pass', 'fail'].includes(task.result?.state) ? 1 : 0
  }
  return (task.tasks ?? []).reduce((count, child) => count + casesRun(child), 0)
}

function topLevelCases(file) {
  return file.tasks.filter((task) => task.type === 'test').map((task) => task.name)
}

export default class PackageRunner extends TestRunner {
  // Before `aroundEach` sets anything up, so a stub it installs lasts through the test and its
  // teardown. (Vitest's own restore options act after `aroundEach` has entered.)
  onBeforeRunTask(test) {
    restore()
    return super.onBeforeRunTask?.(test)
  }

  // Checked on what Vitest collected, so every way of asking for concurrency or of registering a
  // case is caught. A file whose collection recorded a violation fails even when every test is
  // then skipped, since Vitest runs no suite hooks for a skipped file.
  onCollected(files) {
    const violations = fileViolations()
    for (const file of files) {
      const problems = [...violations]
      const concurrent = concurrentTasks(file.tasks)
      if (concurrent.length > 0) {
        problems.push(`concurrent tests are not allowed here: ${concurrent.join(', ')}`)
      }
      const outside = process.env.TEST_RUNNER_ONE_SUITE ? topLevelCases(file) : []
      if (outside.length > 0) {
        problems.push(`test outside a suite in ${file.name}: ${outside.join(', ')}`)
      }
      if (problems.length > 0) {
        failFile(file, problems)
      }
    }
  }

  onAfterRunTask(test) {
    super.onAfterRunTask(test)
    restore()
  }

  // A test skipped while it runs (`context.skip()`) never reaches `onAfterRunTask`; this runs
  // after its `afterEach`, fixtures and `onTestFinished`, before the end of `aroundEach`.
  onAfterRetryTask(test, options) {
    super.onAfterRetryTask?.(test, options)
    if (test.result?.pending || test.result?.state === 'skip') {
      restore()
    }
  }

  async onAfterRunSuite(suite) {
    if (suite.file === suite) {
      // The next file may share this environment, so a forgotten fake clock ends here.
      vi.useRealTimers()
      putBackRealClock()
      try {
        const problems = fileVerdict(casesRun(suite))
        if (problems.length > 0) {
          failFile(suite, problems)
        }
      } finally {
        if (process.env.TEST_RUNNER_NODE_PACKAGE) {
          seal()
        } else {
          deactivate()
        }
      }
    }
    await super.onAfterRunSuite(suite)
  }
}
