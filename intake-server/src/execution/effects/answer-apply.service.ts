import type { PoolClient } from 'pg'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { lockRun } from '#/execution/authority.service.ts'
import { cancellationVersion } from '#/execution/cancellation.service.ts'
import type { SupportedConflictReason } from '#/execution/schema.ts'
import { executorTransaction } from '#/execution/transaction.ts'
import type { inventoryTransport } from '#/inventory/transport.ts'
import { clock } from '#/time/clock.ts'
import { namedRecordTaken } from './answer-facts.service.ts'
import { answerOffered } from './create-answers.ts'
import {
  acceptsAny,
  closeInterruptedWrites,
  type AcceptsCheck,
  type SupportedJournalContext,
  type SupportedRecovery,
} from './effects-journal.service.ts'
import { supportedStates, type SupportedState } from './effects-state.service.ts'
import type { EffectStep } from './effects-step.ts'
import { findKeyedRecord } from './order-apply.service.ts'
import { isKeyedCreate } from './order-steps.ts'
import { readMatchingStock, stockReader } from './matching-stock.service.ts'
import { insertSupportedConflict } from './supported-assessments.repository.ts'
import { selectSentCreateIntent } from './supported-journal.repository.ts'

type Transport = ReturnType<typeof inventoryTransport>

/** The most of a Part's newest stock an answer looks through. */
const MOST_STOCK = 100

/**
 * Applies the operator's answer for one unknown effect, sending no write. Returns `check` when the
 * answer names a record for the step's own verification to read, else `done`. An answer the run no
 * longer offers does nothing.
 */
export async function applyCreateAnswer(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectStep,
  recovery: SupportedRecovery,
  current: SupportedState,
): Promise<'check' | 'done'> {
  if (recovery.kind === 'keep_as_found') {
    await settle(context, recovery, current, keptRecord)
    return 'done'
  }
  const answer = recovery.kind === 'name_record' ? 'name_record' : 'settle_not_made'
  if (!answerOffered(current, answer, clock.wallNow())) {
    return 'done'
  }
  await closeInterruptedWrites(context, step, null)
  if (answer === 'name_record') {
    return 'check'
  }
  if (await nothingFound(deps, context, transport, step, recovery, current)) {
    await settle(context, recovery, current, neverMade)
  }
  return 'done'
}

/** Looks once more for what the create may have made. False when a read failed, or found it. */
async function nothingFound(...lost: Parameters<typeof lookForStock>) {
  const [deps, context, transport, step, recovery, { kind }] = lost
  if ('kind' in step && isKeyedCreate(step.kind)) {
    const work = { deps, context, transport, step, recovery }
    return (await findKeyedRecord(work, 'before_settling')) === 'absent'
  }
  return kind !== 'create_stock' || lookForStock(...lost)
}

/**
 * Reads what the lost create may have made, so the settle can judge each from its own retained reply
 * (`AnswerFacts.matchingStock`). False when a read failed.
 */
async function lookForStock(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectStep,
  recovery: SupportedRecovery,
  current: SupportedState,
) {
  const sent = (await selectSentCreateIntent(context.pool, current, context.runId)).rows[0]
  if (!sent) {
    throw new Error('verification_binding_unavailable')
  }
  const { sentAt, heldBefore } = current.answerFacts!
  const lost = {
    version: context.plan.version,
    request: sent.request_bytes,
    sentAt,
    heldBefore,
    ruledOut: new Set(recovery.ruledOutPks),
  }
  const read = stockReader(deps, context, step, recovery)
  const found = await readMatchingStock(read, context, transport, step, lost, { most: MOST_STOCK })
  return found !== null
}

interface Settled {
  intentId: string
  reason: SupportedConflictReason
}

/** What a fresh read of the run says an answer settles as, or null when it no longer does. */
type Settles = (
  client: PoolClient,
  context: SupportedJournalContext,
  recovery: SupportedRecovery,
  state: SupportedState,
) => Promise<Settled | null>

/** Records an answer, judged again under the locks that record it. */
async function settle(
  context: SupportedJournalContext,
  recovery: SupportedRecovery,
  current: SupportedState,
  settles: Settles,
) {
  await context.health()
  await executorTransaction(context.pool, async (client) => {
    await lockRun(client, context.runId)
    if (recovery.cancelVersion !== BigInt(await cancellationVersion(client, context.runId))) {
      return
    }
    const states = await supportedStates(client, context.runId, context.plan)
    const state = states.find((item) => item.operationKey === current.operationKey)
    const settled = state ? await settles(client, context, recovery, state) : null
    if (settled) {
      const { intentId, reason } = settled
      await insertSupportedConflict(client, intentId, context.runId, current.operationKey, reason)
    }
  })
}

const neverMade: Settles = async (_client, _context, _recovery, state) => {
  const clear =
    answerOffered(state, 'settle_not_made', clock.wallNow()) &&
    state.answerFacts!.matchingStock.length === 0
  return clear && state.createIntentId
    ? { intentId: state.createIntentId, reason: 'create_not_made' }
    : null
}

const keptRecord: Settles = async (client, { runId, plan }, { remotePk }, state) => {
  const check = state.answerFacts?.check
  if (
    !check ||
    remotePk === null ||
    check.remotePk !== remotePk ||
    !answerOffered(state, 'keep_as_found', clock.wallNow()) ||
    (await namedRecordTaken(client, runId, plan, state, remotePk))
  ) {
    return null
  }
  return { intentId: check.intentId, reason: 'record_kept_as_found' }
}

/**
 * Whether a check's result may be recorded. A record the operator named is the create's only while
 * no other effect on the target has it, asked under the target's lock.
 */
export function acceptsNamedRecord(
  context: Pick<SupportedJournalContext, 'runId' | 'plan'>,
  recovery: SupportedRecovery | undefined,
  state: SupportedState,
): AcceptsCheck {
  const { kind, remotePk } = recovery ?? {}
  if (kind !== 'name_record' || !remotePk) {
    return acceptsAny
  }
  return async (client, outcome) =>
    outcome !== 'matches' ||
    !(await namedRecordTaken(client, context.runId, context.plan, state, remotePk))
}
