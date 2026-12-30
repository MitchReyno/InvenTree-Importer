import { cancellationVersion } from '#/execution/cancellation.service.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { canonical } from '@invimport/contracts/json'
import { executorTransaction } from '#/execution/transaction.ts'
import { journalResponse } from '#/execution/journal-response.ts'
import { lockRun, snapshot } from '#/execution/authority.service.ts'
import { selectContextGuardOwner } from '#/execution/guards.repository.ts'
import type { SupportedConflictReason } from '#/execution/schema.ts'
import {
  insertSupportedAssessment,
  insertSupportedConflict,
} from './supported-assessments.repository.ts'
import {
  insertSupportedEffect,
  insertSupportedIntent,
  insertSupportedResult,
  selectIntentTimes,
  selectLatestSend,
  selectOpenWrites,
  selectPreviousSupportedIntents,
  selectSupportedCreates,
} from './supported-journal.repository.ts'
import { supportedStates } from './effects-state.service.ts'
import { isCreateAnswer } from './create-answers.ts'
import { stepRecovery } from './step-recovery.ts'
import { type EffectStep, effectStepKey } from './effects-step.ts'
import type { SupportedJournalContext, SupportedRecovery, SupportedRequestKind } from './model.ts'
export type { SupportedJournalContext, SupportedRecovery, SupportedRequestKind } from './model.ts'

export async function authorizeSupportedRequest(
  context: SupportedJournalContext,
  step: EffectStep,
  kind: SupportedRequestKind,
  specification: unknown,
  recovery: SupportedRecovery | undefined,
): Promise<{ planDigest: string; intentId: string; bytes: Buffer } | null> {
  const intentId = randomUUID()
  const bytes = Buffer.from(canonical(specification))
  return executorTransaction(context.pool, async (client) => {
    const authority = await lockRun(client, context.runId)
    await context.health()
    const guard = await selectContextGuardOwner(client, context)
    if (guard[0]?.active_run !== context.runId) {
      throw new Error('source_not_owned')
    }
    const version = await cancellationVersion(client, context.runId)
    if (version !== '0' && !recovery) {
      return null
    }
    if (recovery && recovery.operationKey !== effectStepKey(step)) {
      throw new Error('recovery_authority_changed')
    }
    // Refused rather than thrown, so apply still reaches the release of its settled source.
    if (recovery && recovery.cancelVersion !== BigInt(version)) {
      return null
    }
    if (kind === 'create') {
      await refuseUnrecoverableCreate(client, context, step, recovery)
    }
    const previous = await selectPreviousSupportedIntents(
      client,
      context,
      effectStepKey(step),
      kind,
    )
    if (
      previous.some(
        (row) => row.requestBytes.equals(bytes) && (!recovery || row.recoveryId === recovery.id),
      )
    ) {
      throw new Error('selected_effect_recovery_required')
    }
    await insertSupportedIntent(
      client,
      intentId,
      context,
      effectStepKey(step),
      recovery,
      kind,
      previous.length + 1,
      bytes,
    )
    return { planDigest: authority.planDigest, intentId, bytes }
  })
}

/** The recoveries that send a write again, each only while `stepRecovery` still offers it. */
const RESENDS: ReadonlySet<string> = new Set([
  'resend_link',
  'resend_tags',
  'resend_receive',
  'resend_order_action',
])

async function refuseUnrecoverableCreate(
  client: PoolClient,
  context: SupportedJournalContext,
  step: EffectStep,
  recovery: SupportedRecovery | undefined,
) {
  const runId = context.runId
  if (recovery && RESENDS.has(recovery.kind)) {
    // A resendable request, checked again from a fresh read just before it is authorised.
    const states = await supportedStates(client, runId, context.plan)
    const own = states.find((state) => state.operationKey === effectStepKey(step))
    if (!own || stepRecovery(own, states) !== recovery.kind) {
      throw new Error('unknown_effect_blocks_create')
    }
    return
  }
  if ((await snapshot(client, runId)).state === 'recovery_required') {
    throw new Error('unknown_effect_blocks_create')
  }
  if (recovery && (recovery.kind === 'verify_effect' || isCreateAnswer(recovery.kind))) {
    throw new Error('assessment_is_read_only')
  }
  const creates = await selectSupportedCreates(client, runId, effectStepKey(step))
  if (creates.some((row) => row.certainty !== 'none')) {
    throw new Error('effect_create_not_recoverable')
  }
}

export async function checkpointSupportedRequest(
  context: SupportedJournalContext,
  step: EffectStep,
  kind: SupportedRequestKind,
  intentId: string,
  outcome: 'response' | 'transport_loss' | 'proven_not_sent',
  received: { status: number; bytes: Buffer } | null,
  evidence: { pks: string[]; confirmed: boolean },
) {
  await executorTransaction(context.pool, async (client) => {
    await lockRun(client, context.runId)
    await insertSupportedResult(
      client,
      intentId,
      outcome,
      received?.status ?? null,
      journalResponse(received?.bytes ?? null),
    )
    if (kind === 'create') {
      await insertSupportedEffect(
        client,
        intentId,
        context,
        effectStepKey(step),
        outcome === 'proven_not_sent' ? 'none' : evidence.confirmed ? 'confirmed' : 'unknown',
        evidence,
      )
    }
  })
}

/**
 * Records the step's writes that a crash left without a result as lost, attributed to `pk`, the
 * one record they can have changed, or to none when a create names none. A check's receipt and an
 * answer need that record of the write they are about.
 */
export async function closeInterruptedWrites(
  context: SupportedJournalContext,
  step: EffectStep,
  pk: string | null,
) {
  const open = await selectOpenWrites(context.pool, context.runId, effectStepKey(step))
  for (const row of open) {
    await checkpointSupportedRequest(context, step, 'create', row.id, 'transport_loss', null, {
      pks: pk === null ? [] : [pk],
      confirmed: false,
    })
  }
}

/** The step's latest send with a recorded outcome, which a read-back's receipt names. */
export async function latestSend(context: SupportedJournalContext, step: EffectStep) {
  const rows = await selectLatestSend(context.pool, context.runId, effectStepKey(step))
  return rows[0]?.id ?? null
}

/** Whether a check may still be recorded, asked under the locks that record it. */
export type AcceptsCheck = (
  client: PoolClient,
  outcome: 'matches' | 'missing_or_changed' | 'unavailable',
) => Promise<boolean>

export async function acceptsAny() {
  return true
}

export async function recordSupportedAssessment(
  pool: Pool,
  runId: string,
  operationKey: string,
  intentId: string,
  createIntentId: string,
  outcome: 'matches' | 'missing_or_changed' | 'unavailable',
  remotePk: string,
  accepts: AcceptsCheck = acceptsAny,
) {
  await executorTransaction(pool, async (client) => {
    await lockRun(client, runId)
    if (!(await accepts(client, outcome))) {
      return
    }
    await insertSupportedAssessment(
      client,
      randomUUID(),
      intentId,
      createIntentId,
      runId,
      operationKey,
      outcome,
      remotePk,
    )
  })
}

/** What the reads before a write say: send it, a conflict that settles it unsent, or nothing. */
export type Precondition =
  | { state: 'expected' }
  | { state: 'conflict'; reason: SupportedConflictReason; intentId: string }
  | { state: 'unavailable' }
  /** InvenTree said a record it needs was deleted, so the run's journal now rules it out. */
  | { state: 'ruled_out' }

/** Records what the re-read `readIntentId` found in the way, so the write is never sent. */
export async function recordSupportedConflict(
  pool: Pool,
  runId: string,
  operationKey: string,
  readIntentId: string,
  reason: SupportedConflictReason,
) {
  await executorTransaction(pool, async (client) => {
    await lockRun(client, runId)
    await insertSupportedConflict(client, readIntentId, runId, operationKey, reason)
  })
}

/**
 * Records that the read `readIntentId` found what the step was to do already done, so it is
 * confirmed and never sent.
 */
export async function recordFoundEffect(
  context: SupportedJournalContext,
  step: EffectStep,
  readIntentId: string,
  pk: string,
) {
  await executorTransaction(context.pool, async (client) => {
    await lockRun(client, context.runId)
    const key = effectStepKey(step)
    await insertSupportedEffect(client, readIntentId, context, key, 'confirmed', { pks: [pk] })
  })
}

/** When each of these requests was about to be sent, by intent. */
export async function sentTimes(client: Pool | PoolClient, intentIds: readonly string[]) {
  const rows = await selectIntentTimes(client, [...intentIds])
  return new Map(rows.map((row) => [row.id, row.sentAt]))
}
