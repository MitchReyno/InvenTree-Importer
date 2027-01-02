import { assert } from 'vitest'
import type { Pool } from 'pg'
import { settleRun } from '#/execution/apply.service.ts'
import { loadRun } from '#/execution/authority.service.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { neverMade, resumable } from '#/execution/effects/state-rules.ts'
import { answerUnknowns } from './create-answers.ts'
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
