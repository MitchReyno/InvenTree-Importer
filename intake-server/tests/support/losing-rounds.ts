import { assert } from 'vitest'
import type { Pool } from 'pg'
import { settleRun } from '#/execution/apply.service.ts'
import { loadRun } from '#/execution/authority.service.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { neverMade, resumable } from '#/execution/effects/state-rules.ts'
import { supportedEffectResultState } from '#/review/supported-effect-result.ts'
import { answerUnknowns, lastAnswer, onceWaited } from './create-answers.ts'
import type { importRounds } from './rounds.ts'

type Rounds = Pick<ReturnType<typeof importRounds>, 'apply' | 'recover' | 'states'>

class Lost extends Error {}

/** Applies a round, losing the first send `loses` picks before InvenTree has it. */
export async function loseSend(
  pool: Pool,
  rounds: Rounds,
  runId: string,
  loses: (step: SupportedState) => boolean,
  recoveryIds: string[] = [],
) {
  const checkpoint = async (phase: string, request: string, intentId?: string) => {
    if (phase !== 'intent_committed' || request !== 'create') {
      return
    }
    const { rows } = await pool.query(
      'SELECT operation_key AS key FROM executor_supported_intent WHERE id = $1',
      [intentId],
    )
    const sent = (await rounds.states(runId)).find((item) => item.operationKey === rows[0].key)
    if (loses(sent!)) {
      throw new Lost()
    }
  }
  await rounds.apply(runId, { recoveryIds, checkpoint }).catch(async (error: unknown) => {
    if (!(error instanceof Lost)) {
      throw error
    }
    // As the runner settles a round it was stopped in.
    await settleRun(pool, await loadRun(pool, runId))
  })
}

/** Answers and resumes a stopped round until it is over. Each send of `loses` made nothing. */
export async function finishRound(
  pool: Pool,
  rounds: Rounds,
  runId: string,
  loses: (step: SupportedState) => boolean = () => false,
) {
  for (;;) {
    await answerUnknowns(rounds, runId)
    const states = await rounds.states(runId)
    const next = states.find(resumable)
    if (!next) {
      const open = states.filter(
        (state) =>
          state.certainty === 'none' &&
          !neverMade(state) &&
          state.conflict !== 'record_kept_as_found',
      )
      assert.isEmpty(open, JSON.stringify(open))
      return states
    }
    const recoveryIds = [await rounds.recover(runId, next.operationKey, 'resume_effect')]
    await loseSend(pool, rounds, runId, loses, recoveryIds)
  }
}

/**
 * Applies a round to its end, losing every send of the kinds given. Each then made nothing, by the
 * operator's word.
 */
export async function loseSends(
  pool: Pool,
  rounds: Rounds,
  runId: string,
  loses: (kind: string) => boolean,
) {
  const lost = ({ kind }: SupportedState) => loses(kind)
  await loseSend(pool, rounds, runId, lost)
  return finishRound(pool, rounds, runId, lost)
}

/**
 * Takes what a stopped round offers, a check once for each step and then an answer, until it is
 * over. That leaves an order as it was where its issue or completion did nothing.
 */
export function finishOrderRound(
  pool: Pool,
  rounds: Rounds,
  runId: string,
  loses: (step: SupportedState) => boolean = () => false,
) {
  const checked = new Set<string>()
  const chosen = (states: SupportedState[]) => {
    const unknown = states.find(({ certainty }) => certainty === 'unknown')
    if (!unknown) {
      const next = states.find(resumable)
      return next && { key: next.operationKey, choice: 'resume_effect' as const }
    }
    const context = { inactive: true, recoveryRequired: true }
    const { recovery_action: offered } = supportedEffectResultState(unknown, context, states)
    const answer = lastAnswer(unknown)
    const choice =
      (offered === 'verify_effect' && checked.has(unknown.operationKey)) || !offered
        ? answer
        : offered
    checked.add(unknown.operationKey)
    return { key: unknown.operationKey, choice: choice ?? offered! }
  }
  return onceWaited(async () => {
    for (let tries = 0; tries < 24; tries += 1) {
      const states = await rounds.states(runId)
      const next = chosen(states)
      if (!next) {
        return states
      }
      const recoveryIds = [await rounds.recover(runId, next.key, next.choice)]
      await loseSend(pool, rounds, runId, loses, recoveryIds)
    }
    return assert.fail('the round ends')
  })
}

/** Applies a round with an order to its end, with every send `loses` picks lost. */
export async function loseOrderSends(
  pool: Pool,
  rounds: Rounds,
  runId: string,
  loses: (step: SupportedState) => boolean,
) {
  await onceWaited(() => loseSend(pool, rounds, runId, loses))
  return finishOrderRound(pool, rounds, runId, loses)
}
