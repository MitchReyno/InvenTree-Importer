import { isEffectsPlan, type EffectsPlan } from './effects-plan.ts'
import { cancellationVersion } from '#/execution/cancellation.service.ts'
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { canonical } from '@invimport/contracts/json'
import type { SupportedRecoveryKind } from '#/execution/schema.ts'
import { lockRun, snapshot } from '#/execution/authority.service.ts'
import { supportedStates, type SupportedState } from './effects-state.service.ts'
import { resumable } from './state-rules.ts'
import { isCheckable } from './order-recovery.ts'
import {
  isStepChoice,
  onlyStepChoices,
  stepChoicesOffered,
  stepRecovery,
  type SelectedKind,
  type StepChoice,
} from './step-recovery.ts'
import { requireEarlierWriteOpen } from '#/execution/cutover-policy.service.ts'
import { claimGuardForRun } from '#/execution/guards.repository.ts'
import { selectOtherSourceRuns } from '#/execution/runs.repository.ts'
import { clock } from '#/time/clock.ts'
import { namedRecordTaken } from './answer-facts.service.ts'
import { answerOffered, isCreateAnswer, type GivenAnswer } from './create-answers.ts'
import {
  insertSupportedRecovery,
  selectSupportedRecoveryKinds,
} from './supported-recoveries.repository.ts'

const NOT_OFFERED: Record<StepChoice, string> = {
  resend_link: 'link_not_resendable',
  settle_without_link: 'link_not_settleable',
  resend_tags: 'tags_not_resendable',
  resend_receive: 'receive_not_resendable',
  settle_not_received: 'receive_not_settleable',
  resend_order_action: 'order_action_not_resendable',
  leave_order_as_is: 'order_action_not_settleable',
}

/** A recovery to select: a kind that names nothing more, or an answer with what it names. */
export type RecoverySelection = Exclude<SupportedRecoveryKind, GivenAnswer['kind']> | GivenAnswer

const NOTHING_NAMED = { remotePk: null, ruledOutPks: null }

export async function selectSupportedRecovery(
  client: PoolClient,
  runId: string,
  key: string,
  actorId: string,
  selection: RecoverySelection,
) {
  const kind = typeof selection === 'string' ? selection : selection.kind
  const authority = await lockRun(client, runId)
  if (authority.actorId !== actorId || !isEffectsPlan(authority.plan)) {
    throw new Error('recovery_scope_mismatch')
  }
  if (kind !== 'verify_effect') {
    await requireEarlierWriteOpen(client, authority.plan)
  }
  const states = await supportedStates(client, runId, authority.plan)
  const state = states.find((item) => item.operationKey === key)
  if (!state) {
    throw new Error('recovery_scope_mismatch')
  }
  if (state.conflict) {
    throw new Error('effect_conflict_recorded')
  }
  let named: { remotePk: string | null; ruledOutPks: string[] | null } = NOTHING_NAMED
  if (typeof selection !== 'string') {
    const refusal = await answerRefusal(client, runId, authority.plan, state, selection)
    if (refusal) {
      throw new Error(refusal)
    }
    named = namedBy(selection, state)
  } else if (isStepChoice(kind)) {
    if (stepRecovery(state, states) !== kind) {
      throw new Error(NOT_OFFERED[kind])
    }
  } else if (kind === 'verify_effect') {
    if (!state.createIntentId || !isCheckable(state)) {
      throw new Error('unattributed_effect_not_verifiable')
    }
  } else if (!resumable(state) || (await snapshot(client, runId)).state === 'recovery_required') {
    throw new Error('effect_create_not_recoverable')
  }
  const prior = await selectOtherSourceRuns(client, authority, runId)
  for (const row of prior) {
    const state = await snapshot(client, row.id)
    if (state.state === 'recovery_required' || state.state === 'queued') {
      throw new Error('source_history_unsettled')
    }
  }
  const version = await cancellationVersion(client, runId)
  const id = randomUUID()
  await insertSupportedRecovery(client, id, runId, key, actorId, version, kind, named)
  await claimGuardForRun(client, runId, authority)
  return id
}

/** What an answer's recovery keeps: the record it names, or every item ruled out so far. */
function namedBy(answer: GivenAnswer, state: SupportedState) {
  if (answer.kind !== 'settle_not_made') {
    return { remotePk: answer.remotePk, ruledOutPks: null }
  }
  const ruledOut = new Set([...(state.answerFacts?.ruledOut ?? []), ...answer.shownPks])
  return { remotePk: null, ruledOutPks: [...ruledOut].sort() }
}

/** Why the run can't take an answer now, or null when it can. */
async function answerRefusal(
  client: PoolClient,
  runId: string,
  plan: EffectsPlan,
  state: SupportedState,
  answer: GivenAnswer,
) {
  const facts = state.answerFacts
  if (!facts || !answerOffered(state, answer.kind, clock.wallNow())) {
    return 'effect_answer_not_offered'
  }
  if (answer.kind === 'settle_not_made') {
    const matching = facts.matchingStock.map((item) => item.pk).sort()
    const shown = [...answer.shownPks].sort()
    return canonical(matching) === canonical(shown) ? null : 'matching_stock_changed'
  }
  if (answer.kind === 'keep_as_found' && facts.check?.remotePk !== answer.remotePk) {
    return 'effect_answer_not_offered'
  }
  const taken = await namedRecordTaken(client, runId, plan, state, answer.remotePk)
  return taken ? 'record_already_attributed' : null
}

/** Why an effect can't take an answer now, for the command to refuse it by. */
export async function givenAnswerRefusal(
  client: PoolClient,
  runId: string,
  plan: EffectsPlan,
  key: string,
  answer: GivenAnswer,
) {
  const state = (await supportedStates(client, runId, plan)).find(
    (item) => item.operationKey === key,
  )
  return state ? answerRefusal(client, runId, plan, state, answer) : 'effect_answer_not_offered'
}

export async function supportedVerificationOnly(client: PoolClient, runId: string, ids: string[]) {
  if (!ids.length) {
    return false
  }
  const selected = await selectSupportedRecoveryKinds(client, runId, ids)
  return selected.length === ids.length && selected.every((row) => row.kind === 'verify_effect')
}

/**
 * Whether a dispatch asks only to resend or settle one of its run's own steps, or gives an answer for
 * an unknown effect, and whether the run still offers that. Anything `other` is known from its kinds alone, with no state read.
 */
export type ChoiceSelection = 'offered' | 'withdrawn' | 'other'

export async function selectedChoices(
  client: PoolClient,
  runId: string,
  plan: EffectsPlan,
  ids: string[],
): Promise<ChoiceSelection> {
  const selected = ids.length ? await selectSupportedRecoveryKinds(client, runId, ids) : []
  const answers = selected.length > 0 && selected.every(({ kind }) => isCreateAnswer(kind))
  if (selected.length !== ids.length || !(answers || onlyStepChoices(selected))) {
    return 'other'
  }
  const states = await supportedStates(client, runId, plan)
  if (answers) {
    return answersOffered(selected, states) ? 'offered' : 'withdrawn'
  }
  return stepChoicesOffered(selected, states) ? 'offered' : 'withdrawn'
}

function answersOffered(selected: readonly SelectedKind[], states: readonly SupportedState[]) {
  const now = clock.wallNow()
  return selected.every(({ operationKey, kind }) => {
    const state = states.find((item) => item.operationKey === operationKey)
    return state !== undefined && isCreateAnswer(kind) && answerOffered(state, kind, now)
  })
}
