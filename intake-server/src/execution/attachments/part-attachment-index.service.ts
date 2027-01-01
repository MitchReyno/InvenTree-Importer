import { DATASHEET_COMMENT } from '#/inventory/datasheet.ts'
import { canonical, DecodeError } from '@invimport/contracts/json'
import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { Pool, PoolClient } from 'pg'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { gapsFillKey } from '#/execution/effects/stage-effects-scope.ts'
import { partTransferKey, type PartTransfer } from './part-attachment-plan.ts'
import { decodeExecutablePlan } from '#/execution/media-plan.ts'
import { selectRunPlan } from '#/execution/runs.repository.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import {
  insertPartTransfer,
  selectPriorOperationKind,
  selectRetainedPartTransfer,
} from '#/execution/effects/identities.repository.ts'
import {
  claimsReader,
  uploadClaimKey,
  type Claim,
  type ClaimsReader,
} from '#/execution/claims.service.ts'
import type { UploadClaimRow } from '#/execution/claims.repository.ts'

export class TransferRefusal extends IntakeError {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

/** The original upload determines the expected remote comment, including across subjects. */
export async function priorTransferComment(
  client: Pool | PoolClient,
  prior: NonNullable<PartTransfer['prior']>,
) {
  const [operation] = await selectPriorOperationKind(client, prior)
  if (operation?.kind === 'datasheet_fill') {
    return DATASHEET_COMMENT
  }
  if (operation?.kind !== 'part_attachment') {
    throw new DecodeError('part_transfer_history_invalid')
  }
  const original = await transferRunPlan(client, prior)
  const uploaded = original.partAttachments.find(
    (item) => partTransferKey(item) === prior.operationKey,
  )
  return uploaded?.comment ?? undefined
}

/** The plan of the run that uploaded a file, as it was approved. */
async function transferRunPlan(client: Pool | PoolClient, row: { runId: string }) {
  const [approved] = await selectRunPlan(client, row.runId)
  if (!approved) {
    throw new DecodeError('part_transfer_history_missing')
  }
  const original = decodeExecutablePlan(approved.bytes, approved.digest)
  if (!isEffectsPlan(original)) {
    throw new DecodeError('part_transfer_history_invalid')
  }
  return original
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

export async function priorPartTransfer(
  client: Pool | PoolClient,
  plan: Pick<EffectsPlan, 'targetId' | 'originalSourceKey'>,
  transfer: PartTransfer,
  claims: ClaimsReader = claimsReader(client),
): Promise<PartTransfer['prior']> {
  const uploads = await claims.uploads(plan, transfer.version.blobDigest)
  let prior: PartTransfer['prior'] = null
  for (const { live } of uploads.values()) {
    // An upload that was never made can be sent again, so nothing of it is reused.
    if (!live) {
      continue
    }
    const { row } = live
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
    const found = confirmedTransfer(plan, transfer, live)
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

/** Why a file sent once isn't confirmed and never will be. */
const NOT_SENT_AGAIN = {
  gone: 'The earlier upload of this file was deleted in InvenTree',
  kept: 'You kept the earlier upload of this file as InvenTree has it',
}

/** Resolve a created destination using the original approval and its confirmed create result. */
function confirmedTransfer(
  plan: Pick<EffectsPlan, 'targetId' | 'originalSourceKey'>,
  transfer: PartTransfer,
  { row, plan: original, states, state: output, outcome }: Claim<UploadClaimRow>,
): PartTransfer['prior'] {
  if (
    !isEffectsPlan(original) ||
    original.targetId !== plan.targetId ||
    original.originalSourceKey !== plan.originalSourceKey
  ) {
    throw new DecodeError('part_transfer_history_invalid')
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
    throw new DecodeError('part_transfer_history_invalid')
  }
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
  if (
    output?.certainty !== 'confirmed' ||
    output.remotePks.length !== 1 ||
    !output.createIntentId
  ) {
    const ended = outcome === 'gone' || outcome === 'kept' ? NOT_SENT_AGAIN[outcome] : null
    if (ended) {
      throw new TransferRefusal(
        'part_transfer_history_unconfirmed',
        `${ended}, and it isn’t sent there again. Remove the file from this Part, or choose another, before preparing again.`,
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

export async function retainPartTransfers(
  client: PoolClient,
  runId: string,
  plan: EffectsPlan,
  claims: ClaimsReader = claimsReader(client),
) {
  for (const { transfer, operationKey } of indexedTransfers(plan)) {
    if (transfer.prior) {
      await requirePriorPartTransfer(client, plan, transfer)
      continue
    }
    // Reservation holds the target row lock while checking and indexing this upload.
    if (await priorPartTransfer(client, plan, transfer, claims)) {
      throw new DecodeError('part_transfer_history_changed')
    }
    const uploads = await claims.uploads(plan, transfer.version.blobDigest)
    const follows = uploads.get(
      uploadClaimKey({ ...transfer, versionId: transfer.version.versionId }),
    )
    if (follows?.live) {
      throw new Error('claim_live')
    }
    const replaces = follows?.last.runId ?? null
    await insertPartTransfer(client, plan, transfer, runId, operationKey, replaces)
  }
}

export async function requirePriorPartTransfer(
  client: Pool | PoolClient,
  plan: EffectsPlan,
  transfer: PartTransfer,
) {
  const prior = await priorPartTransfer(client, plan, transfer)
  if (!prior || canonical(prior) !== canonical(transfer.prior)) {
    throw new DecodeError('part_transfer_history_changed')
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
    const retained = await selectRetainedPartTransfer(client, plan, transfer, runId, operationKey)
    const row = retained[0]
    if (
      !row ||
      row.runId !== runId ||
      row.operationKey !== operationKey ||
      row.artifactKey !== transfer.artifactKey
    ) {
      throw new DecodeError('part_transfer_authority_missing')
    }
  }
}
