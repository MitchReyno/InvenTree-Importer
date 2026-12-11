import { DATASHEET_COMMENT } from '#/inventory/datasheet.ts'
import { canonical } from '@invimport/contracts/json'
import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import { and, eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  partTransfers,
  executorRuns,
  executorApprovals,
  supportedOperations,
} from '#/execution/schema.ts'
import { decodeExecutablePlan } from '#/execution/media-plan.ts'
import { supportedStates } from '#/execution/effects/effects-state.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { gapsFillKey } from '#/execution/effects/stage-effects-scope.ts'
import { partTransferKey, type PartTransfer } from './part-attachment-plan.ts'
import { IntakeError } from '#/errors/intake-error.ts'

export class TransferRefusal extends IntakeError {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

/** The original indexed operation determines the expected remote comment, including across subjects. */
export async function priorTransferComment(
  client: Pool | PoolClient,
  prior: NonNullable<PartTransfer['prior']>,
) {
  const [operation] = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ kind: supportedOperations.kind })
      .from(supportedOperations)
      .where(
        and(
          eq(supportedOperations.runId, prior.runId),
          eq(supportedOperations.operationKey, prior.operationKey),
        ),
      ),
  )
  if (operation?.kind === 'datasheet_fill') {
    return DATASHEET_COMMENT
  }
  if (operation?.kind !== 'part_attachment') {
    throw new Error('part_transfer_history_invalid')
  }
  return undefined
}

/** Both upload roles retain the same file identity under their original journal operation. */
function indexedTransfers(plan: EffectsPlan) {
  const uploads = plan.partAttachments.map((transfer) => ({
    transfer,
    operationKey: partTransferKey(transfer),
  }))
  for (const fill of plan.gapsFills ?? []) {
    if (fill.kind === 'datasheet') {
      uploads.push({
        operationKey: gapsFillKey(fill),
        transfer: {
          partSubjectId: fill.partSubjectId,
          destinationKey: `existing:${fill.part}`,
          part: fill.part,
          partOperationKey: null,
          artifactKey: fill.artifactKey,
          version: fill.version,
          prior: null,
        },
      })
    }
  }
  return uploads
}

function retainedTransfer(
  plan: Pick<EffectsPlan, 'targetId' | 'originalSourceKey'>,
  transfer: PartTransfer,
) {
  return and(
    eq(partTransfers.targetId, plan.targetId),
    eq(partTransfers.originalKey, plan.originalSourceKey),

    eq(partTransfers.blobDigest, Buffer.from(transfer.version.blobDigest, 'hex')),
  )
}

export async function priorPartTransfer(
  client: Pool | PoolClient,
  plan: Pick<EffectsPlan, 'targetId' | 'originalSourceKey'>,
  transfer: PartTransfer,
): Promise<PartTransfer['prior']> {
  const transferRows = await executeDatabaseQuery(
    queryDatabase(client).select().from(partTransfers).where(retainedTransfer(plan, transfer)),
  )
  let prior: PartTransfer['prior'] = null
  for (const row of transferRows) {
    if (
      row.destinationKey !== transfer.destinationKey &&
      (!transfer.part ||
        (row.destinationKey.startsWith('existing:') &&
          row.destinationKey !== `existing:${transfer.part}`))
    ) {
      continue
    }
    if (
      transfer.prior &&
      (row.runId !== transfer.prior.runId || row.operationKey !== transfer.prior.operationKey)
    ) {
      continue
    }
    const found = await confirmedTransfer(client, plan, transfer, row)
    if (found && prior) {
      throw new TransferRefusal(
        'part_transfer_history_ambiguous',
        'More than one earlier upload matches this file and Part. Inspect the recorded attachments before proceeding.',
      )
    }
    prior = found ?? prior
  }
  return prior
}

/** Resolve a created destination using the original approval and its confirmed create result. */
async function confirmedTransfer(
  client: Pool | PoolClient,
  plan: Pick<EffectsPlan, 'targetId' | 'originalSourceKey'>,
  transfer: PartTransfer,
  row: typeof partTransfers.$inferSelect,
): Promise<PartTransfer['prior']> {
  const approved = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        plan_bytes: executorApprovals.planBytes,
        plan_digest: executorApprovals.planDigest,
      })
      .from(executorRuns)
      .innerJoin(executorApprovals, eq(executorApprovals.id, executorRuns.approvalId))
      .where(eq(executorRuns.id, row.runId)),
  )
  const authority = approved[0]
  if (!authority) {
    throw new Error('part_transfer_history_missing')
  }
  const original = decodeExecutablePlan(authority.plan_bytes, authority.plan_digest)
  if (
    !isEffectsPlan(original) ||
    original.targetId !== plan.targetId ||
    original.originalSourceKey !== plan.originalSourceKey
  ) {
    throw new Error('part_transfer_history_invalid')
  }
  const retained = indexedTransfers(original).find(
    (item) => item.operationKey === row.operationKey,
  )?.transfer
  if (
    !retained ||
    retained.prior !== null ||
    retained.partSubjectId !== row.partSubjectId ||
    retained.destinationKey !== row.destinationKey ||
    retained.version.versionId !== row.versionId ||
    retained.version.blobDigest !== transfer.version.blobDigest ||
    retained.artifactKey !== row.artifactKey
  ) {
    throw new Error('part_transfer_history_invalid')
  }
  const states = await supportedStates(client, row.runId, original)
  if (retained.destinationKey !== transfer.destinationKey) {
    const created = states.find((state) => state.operationKey === retained.partOperationKey)
    const destination =
      retained.part ??
      (created?.certainty === 'confirmed' && created.remotePks.length === 1
        ? created.remotePks[0]
        : null)
    if (!destination || destination !== transfer.part) {
      return null
    }
  }
  const output = states.find((item) => item.operationKey === row.operationKey)
  if (
    output?.certainty !== 'confirmed' ||
    output.remotePks.length !== 1 ||
    !output.createIntentId
  ) {
    if (output?.conflict === 'datasheet_present' && !output.createIntentId) {
      throw new TransferRefusal(
        'datasheet_transfer_conflict',
        'The earlier upload was withheld because a datasheet was already present. Check the Part before preparing again.',
      )
    }
    throw new TransferRefusal(
      'part_transfer_history_unconfirmed',
      'The previous upload has no confirmed result. Resolve it on the original run before preparing another upload.',
    )
  }
  return {
    runId: row.runId,
    operationKey: row.operationKey,
    intentId: output.createIntentId,
    pk: output.remotePks[0],

    artifactKey: row.artifactKey,
  }
}

export async function retainPartTransfers(client: PoolClient, runId: string, plan: EffectsPlan) {
  for (const { transfer, operationKey } of indexedTransfers(plan)) {
    if (transfer.prior) {
      await requirePriorPartTransfer(client, plan, transfer)
      continue
    }
    // Reservation holds the target row lock while checking and indexing this upload.
    if (await priorPartTransfer(client, plan, transfer)) {
      throw new Error('part_transfer_history_changed')
    }
    await executeDatabaseQuery(
      queryDatabase(client)
        .insert(partTransfers)
        .values({
          targetId: plan.targetId,
          originalKey: plan.originalSourceKey,
          partSubjectId: transfer.partSubjectId,
          destinationKey: transfer.destinationKey,
          versionId: transfer.version.versionId,
          blobDigest: Buffer.from(transfer.version.blobDigest, 'hex'),
          runId,
          operationKey,
          artifactKey: transfer.artifactKey,
        }),
    )
  }
}

export async function requirePriorPartTransfer(
  client: Pool | PoolClient,
  plan: EffectsPlan,
  transfer: PartTransfer,
) {
  const prior = await priorPartTransfer(client, plan, transfer)
  if (!prior || canonical(prior) !== canonical(transfer.prior)) {
    throw new Error('part_transfer_history_changed')
  }
}

export async function requirePartTransfers(
  client: Pool | PoolClient,
  runId: string,
  plan: EffectsPlan,
) {
  for (const { transfer, operationKey } of indexedTransfers(plan)) {
    if (transfer.prior) {
      await requirePriorPartTransfer(client, plan, transfer)
      continue
    }
    const retained = await executeDatabaseQuery(
      queryDatabase(client)
        .select({
          runId: partTransfers.runId,
          operationKey: partTransfers.operationKey,
          artifactKey: partTransfers.artifactKey,
        })
        .from(partTransfers)
        .where(
          and(
            retainedTransfer(plan, transfer),
            eq(partTransfers.versionId, transfer.version.versionId),
            eq(partTransfers.destinationKey, transfer.destinationKey),
            eq(partTransfers.partSubjectId, transfer.partSubjectId),
            eq(partTransfers.runId, runId),
            eq(partTransfers.operationKey, operationKey),
          ),
        ),
    )
    const row = retained[0]
    if (
      !row ||
      row.runId !== runId ||
      row.operationKey !== operationKey ||
      row.artifactKey !== transfer.artifactKey
    ) {
      throw new Error('part_transfer_authority_missing')
    }
  }
}
