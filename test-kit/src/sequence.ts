import { createHash } from 'node:crypto'

import fc from 'fast-check'

import { executedTuples } from './executed.ts'
import { runs, type Harness } from './profile.ts'

type Env = Record<string, string | undefined>

/** The environment variable that replays one failure, as the failure's `replay:` line gives it. */
export const REPLAY_VARIABLE = 'SEQUENCE_REPLAY'

/** `1` makes each check search new cases, as CI's nightly and manual runs do. */
export const NEW_SEEDS_VARIABLE = 'SEQUENCE_NEW_SEEDS'

/**
 * The seed a search starts from: always the same one for a harness and variant, so a change is
 * never failed by a case another run didn't have. Undefined lets fast-check choose a new one.
 */
function searchSeed(env: Env, harness: Harness, variant: string): number | undefined {
  const asked = env[NEW_SEEDS_VARIABLE]
  if (asked === '1') {
    return undefined
  }
  if (asked) {
    throw new Error(
      `sequence_new_seeds_invalid: ${NEW_SEEDS_VARIABLE} is "${asked}", not 1 or unset`,
    )
  }
  return createHash('sha256')
    .update(JSON.stringify([harness, variant]))
    .digest()
    .readInt32BE()
}

type Replay = { harness: string; variant: string; seed: number; path: string }

/** The replay set for this harness and variant, if any; a replay for another check is ignored. */
function replayFor(env: Env, harness: Harness, variant: string): Replay | undefined {
  const text = env[REPLAY_VARIABLE]
  if (!text) {
    return undefined
  }
  const parsed = JSON.parse(text) as Partial<Replay>
  if (
    typeof parsed.harness !== 'string' ||
    typeof parsed.variant !== 'string' ||
    typeof parsed.seed !== 'number' ||
    typeof parsed.path !== 'string'
  ) {
    throw new Error(
      `sequence_replay_invalid: ${REPLAY_VARIABLE} needs a harness, a variant, a numeric seed and a path`,
    )
  }
  return parsed.harness === harness && parsed.variant === variant ? (parsed as Replay) : undefined
}

/** How long a failure may shrink before the smallest case found so far is reported. */
export const SHRINK_LIMIT_MS = 20_000

const SHOWN_COUNTEREXAMPLE = 1_000

/** The failure text: what failed, the replay setting, the shrunk counterexample and its error. */
export function failureReport(
  harness: Harness,
  variant: string,
  runsBeforeFailure: number,
  details: fc.RunDetails<unknown>,
) {
  const replay = JSON.stringify({
    harness,
    variant,
    seed: details.seed,
    path: details.counterexamplePath,
  })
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
    `sequence_failed: ${harness} (${variant}) after ${runsBeforeFailure} runs, shrunk ${details.numShrinks} times${stopped}`,
    `replay: ${REPLAY_VARIABLE}='${replay}'`,
    `counterexample: ${shown}`,
    `error: ${error}`,
  ].join('\n')
}

type Arbitraries<Ts extends unknown[]> = { [K in keyof Ts]: fc.Arbitrary<Ts[K]> }
type Predicate<Ts extends unknown[]> = (...args: Ts) => boolean | void | Promise<boolean | void>

function propertyOf<Ts extends [unknown, ...unknown[]]>(
  arbitraries: Arbitraries<Ts>,
  predicate: Predicate<Ts>,
) {
  const build = fc.asyncProperty as unknown as (
    ...parts: [...fc.Arbitrary<unknown>[], (...args: Ts) => Promise<boolean | void>]
  ) => fc.IAsyncProperty<Ts>
  return build(...(arbitraries as fc.Arbitrary<unknown>[]), async (...args: Ts) =>
    predicate(...args),
  )
}

/**
 * Checks `predicate` over the arbitraries as many times as the profile gives the harness, and
 * prints and returns the executed line. The cases are the same on every run, unless
 * `SEQUENCE_NEW_SEEDS` asks for new ones. A failure shrinks for at most `shrinkLimitMs`, then throws
 * `failureReport`. When `SEQUENCE_REPLAY` names this harness and variant, the predicate runs on
 * that one case alone. Any fast-check arbitrary works, including `fc.commands` and `fc.scheduler`.
 */
export async function check<Ts extends [unknown, ...unknown[]]>(
  harness: Harness,
  variant: string,
  arbitraries: Arbitraries<Ts>,
  predicate: Predicate<Ts>,
  env: Env = process.env,
  { shrinkLimitMs = SHRINK_LIMIT_MS }: { shrinkLimitMs?: number } = {},
) {
  const replay = replayFor(env, harness, variant)
  if (replay) {
    // fast-check reaches the path's case first, then tries its shrinks while it passes.
    let reached = false
    const once = propertyOf(arbitraries, (...args: Ts) => {
      if (reached) {
        return true
      }
      reached = true
      return predicate(...args)
    })
    const replayed = await fc.check(once, {
      seed: replay.seed,
      path: replay.path,
      endOnFailure: true,
    })
    if (!reached) {
      throw new Error(
        `sequence_replay_unresolved: ${harness} (${variant}) has no case at path ${replay.path}`,
      )
    }
    const executed = executedTuples(harness, variant, env).add(replay.seed, 1).report()
    if (!replayed.failed) {
      return executed
    }
    throw new Error(failureReport(harness, variant, 1, replayed as fc.RunDetails<unknown>))
  }
  const property = propertyOf(arbitraries, predicate)
  const seed = searchSeed(env, harness, variant)
  const found = await fc.check(property, {
    numRuns: runs(harness, env),
    endOnFailure: true,
    ...(seed === undefined ? {} : { seed }),
  })
  const executed = executedTuples(harness, variant, env).add(found.seed, found.numRuns).report()
  if (!found.failed) {
    return executed
  }
  // Shrinking starts again from the failing case, so it can stop on time with a case to replay.
  // fast-check stops waiting at the limit but doesn't cancel the attempt it was running, so each
  // attempt is tracked and joined before `check` returns.
  const attempts = new Set<Promise<unknown>>()
  const tracked = propertyOf(arbitraries, (...args: Ts) => {
    const attempt = Promise.resolve().then(() => predicate(...args))
    attempts.add(attempt)
    void attempt.then(
      () => attempts.delete(attempt),
      () => attempts.delete(attempt),
    )
    return attempt
  })
  const shrunk = await fc.check(tracked, {
    seed: found.seed,
    path: found.counterexamplePath ?? undefined,
    interruptAfterTimeLimit: shrinkLimitMs,
    markInterruptAsFailure: false,
  })
  await Promise.allSettled([...attempts])
  // A limit reached before the failure reproduced leaves no shrunk path; report the original.
  // TODO(#729): a failure on fc.pre's skip budget has no path either, so its replay is unusable.
  const reported = shrunk.failed && shrunk.counterexamplePath !== null ? shrunk : found
  throw new Error(
    failureReport(harness, variant, found.numRuns, reported as fc.RunDetails<unknown>),
  )
}

export { fc }
