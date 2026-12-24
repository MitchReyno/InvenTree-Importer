import type { GivenAnswer } from '#/execution/effects/create-answers.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import type { Clock } from '#/time/clock.ts'
import { capturedClock, withClock } from './clocks.ts'
import type { FourthEffects } from './fourth-effects.ts'
import type { InProcessApply } from './in-process-apply.ts'

/** Past the wait for "nothing was made". */
const WAITED_MS = 10 * 60_000

function waitedClock(): Clock {
  const real = capturedClock()
  return {
    ...real,
    wallNow: () => new Date(real.epochMs() + WAITED_MS),
    epochMs: () => real.epochMs() + WAITED_MS,
  }
}

/** Runs `work` as it runs once the wait for "nothing was made" is over. */
export const onceWaited = <T>(work: () => Promise<T>) => withClock(waitedClock(), work)

export interface AnswerOptions extends Omit<InProcessApply, 'recoveryIds'> {
  /** Runs once the answer is selected and before the runner applies it. */
  selected?: () => Promise<unknown>
}

/** Gives one answer after the wait and applies it. */
export function answerEffect(
  f: Pick<FourthEffects, 'recover' | 'apply'>,
  runId: string,
  key: string,
  answer: GivenAnswer,
  { selected, ...options }: AnswerOptions = {},
) {
  return onceWaited(async () => {
    const recoveryIds = [await f.recover(runId, key, answer)]
    await selected?.()
    return f.apply(runId, { ...options, recoveryIds })
  })
}

/**
 * The answer that settles an unknown effect no recovery will: keeping the record its check found
 * changed, or that nothing was made, past every item shown. Null when it takes neither yet.
 */
export function lastAnswer(state: Pick<SupportedState, 'remotePks' | 'answerFacts'>) {
  const facts = state.answerFacts
  if (facts?.check?.found === 'differs') {
    return { kind: 'keep_as_found', remotePk: facts.check.remotePk } as const
  }
  return facts && !state.remotePks.length
    ? ({
        kind: 'settle_not_made',
        shownPks: facts.matchingStock.map((item) => item.pk),
      } as const)
    : null
}

/** Answers for whatever a run still doesn't know, and returns what it was told of each. */
export async function answerUnknowns(
  f: Pick<FourthEffects, 'recover' | 'apply' | 'states'>,
  runId: string,
) {
  const given: { key: string; answer: GivenAnswer }[] = []
  // A second "nothing was made" rules out what the first one found.
  for (let round = 0; round < 4; round += 1) {
    const unknown = (await f.states(runId)).find((state) => state.certainty === 'unknown')
    const answer = unknown && lastAnswer(unknown)
    if (!unknown || !answer) {
      break
    }
    given.push({ key: unknown.operationKey, answer })
    await answerEffect(f, runId, unknown.operationKey, answer)
  }
  return given
}
