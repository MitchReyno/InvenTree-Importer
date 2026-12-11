import fc from 'fast-check'

import { executedTuples } from './executed.ts'
import { runs, type Harness } from './profile.ts'

type Env = Record<string, string | undefined>

/** The environment variable that replays one failure, as `{"seed":…,"path":"…"}`. */
export const REPLAY_VARIABLE = 'SEQUENCE_REPLAY'

type Replay = { seed: number; path: string }

function replayFrom(env: Env): Replay | undefined {
  const text = env[REPLAY_VARIABLE]
  if (!text) {
    return undefined
  }
  const parsed = JSON.parse(text) as Partial<Replay>
  if (typeof parsed.seed !== 'number' || typeof parsed.path !== 'string') {
    throw new Error(`sequence_replay_invalid: ${REPLAY_VARIABLE} needs a numeric seed and a path`)
  }
  return { seed: parsed.seed, path: parsed.path }
}

/** How long a failure may shrink before the smallest case found so far is reported. */
export const SHRINK_LIMIT_MS = 20_000

const SHOWN_COUNTEREXAMPLE = 1_000

/** The failure text: what failed, the replay setting, the shrunk counterexample and its error. */
export function failureReport(
  harness: Harness,
  runsBeforeFailure: number,
  details: fc.RunDetails<unknown>,
) {
  const replay = JSON.stringify({ seed: details.seed, path: details.counterexamplePath })
  const error =
    details.errorInstance instanceof Error
      ? details.errorInstance.message
      : String(details.errorInstance)
  const counterexample = fc.stringify(details.counterexample)
  const shown =
    counterexample.length > SHOWN_COUNTEREXAMPLE
      ? `${counterexample.slice(0, SHOWN_COUNTEREXAMPLE)}… (${counterexample.length} characters)`
      : counterexample
  const stopped = details.interrupted ? ', stopped at the shrink time limit' : ''
  return [
    `sequence_failed: ${harness} after ${runsBeforeFailure} runs, shrunk ${details.numShrinks} times${stopped}`,
    `replay: ${REPLAY_VARIABLE}='${replay}'`,
    `counterexample: ${shown}`,
    `error: ${error}`,
  ].join('\n')
}

/**
 * Runs a fast-check property as many times as the profile gives the harness, or replays one
 * failure when `SEQUENCE_REPLAY` is set, and prints and returns the executed line. A failure shrinks for
 * at most `shrinkLimitMs`, then throws `failureReport`, whose replay line reruns that exact case.
 * Build the property with any fast-check arbitrary, including `fc.commands` and `fc.scheduler`.
 */
export async function check<Ts extends [unknown, ...unknown[]]>(
  harness: Harness,
  variant: string,
  property: fc.IAsyncPropertyWithHooks<Ts> | fc.IPropertyWithHooks<Ts>,
  env: Env = process.env,
  { shrinkLimitMs = SHRINK_LIMIT_MS }: { shrinkLimitMs?: number } = {},
) {
  const asserted = property as fc.IAsyncProperty<Ts>
  const replay = replayFrom(env)
  const found = await fc.check(
    asserted,
    replay
      ? { seed: replay.seed, path: replay.path, endOnFailure: true }
      : { numRuns: runs(harness, env), endOnFailure: true },
  )
  const executed = executedTuples(harness, variant, env).add(found.seed, found.numRuns).report()
  if (!found.failed) {
    return executed
  }
  // Shrinking starts again from the failing case, so it can stop on time with a case to replay.
  const shrunk = replay
    ? found
    : await fc.check(asserted, {
        seed: found.seed,
        path: found.counterexamplePath ?? undefined,
        interruptAfterTimeLimit: shrinkLimitMs,
        markInterruptAsFailure: false,
      })
  const reported = shrunk.failed ? shrunk : found
  throw new Error(failureReport(harness, found.numRuns, reported as fc.RunDetails<unknown>))
}

export { fc }
