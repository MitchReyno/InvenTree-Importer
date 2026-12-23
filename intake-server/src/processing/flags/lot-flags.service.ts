import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type {
  CaptureSnapshotDto,
  FlagResolutionDto,
  FlagResolutionReceiptDto,
  LotFlagsDto,
} from '@invimport/contracts'
import { captureInTransaction, lockCaptureForInputs } from '#/capture/capture.service.ts'
import { retiredLots } from '#/capture/reads.service.ts'
import { appendEvent, idempotent } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import { storableText } from '#/db/storable-text.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { fail } from '#/processing/model.ts'
import { commandScope } from '#/processing/scope.service.ts'
import {
  countJobFlags,
  countOpenLotFlags,
  insertLotFlag,
  selectLineageFlags,
  selectLotFlag,
  selectOpenFlags,
  selectSameFlag,
  updateFlagResolved,
  updateFlagWithdrawn,
  type FlagContent,
  type StoredFlag,
} from './lot-flags.repository.ts'

export type { FlagContent, StoredFlag }

/** One of the batch's flags, or undefined. */
export async function batchFlag(client: PoolClient, batchId: string, id: string) {
  return (await selectLotFlag(client, batchId, id)).rows[0] as StoredFlag | undefined
}

/** The flag its lineage already raised with this content, open or resolved, or undefined. */
export async function sameFlag(client: PoolClient, flag: FlagContent) {
  return (await selectSameFlag(client, flag)).rows[0] as StoredFlag | undefined
}

export async function openFlagCount(client: PoolClient, flag: FlagContent) {
  return (await countOpenLotFlags(client, flag.batchId, flag.lotId, flag.kind)).rows[0].count
}

export async function jobFlagCount(client: PoolClient, jobId: string) {
  return (await countJobFlags(client, jobId)).rows
}

/** What a lineage still has open on live lots, for its later sessions to withdraw. */
export async function lineageFlags(client: PoolClient, batchId: string, jobId: string) {
  const flags = (await selectLineageFlags(client, jobId)).rows
  if (!flags.length) {
    return flags
  }
  const retired = new Set((await retiredLots(client, batchId)).map((row) => row.lot_id))
  return flags.filter((flag) => !retired.has(flag.lot_id))
}

/** Stores a new open flag. The caller holds the capture lock, which orders it before approval. */
export async function addFlag(client: PoolClient, flag: FlagContent, attemptId: string) {
  const id = randomUUID()
  await insertLotFlag(client, { ...flag, id, attemptId, state: 'open' })
  return id
}

export async function withdrawFlag(client: PoolClient, id: string) {
  await updateFlagWithdrawn(client, id, 'withdrawn')
}

function liveLots(capture: CaptureSnapshotDto) {
  return new Set(capture.lots.filter((lot) => !lot.retired).map((lot) => lot.id))
}

/** The batch's open flags. A retired lot's are left out, since it is never approved. */
export async function openLotFlags(
  client: PoolClient,
  capture: CaptureSnapshotDto,
): Promise<LotFlagsDto> {
  const live = liveLots(capture)
  const rows = (await selectOpenFlags(client, capture.id)).rows
  return {
    batch_id: capture.id,
    flags: rows
      .filter((row) => live.has(row.lot_id))
      .map(({ job_id: _lineage, raised_at: raisedAt, ...flag }) => ({
        ...flag,
        raised_at: raisedAt.toISOString(),
      })),
  }
}

/**
 * The operator resolves a problem, giving a reason, or dismisses a suggestion. The caller holds the
 * capture lock.
 */
export async function resolveLotFlag(
  client: PoolClient,
  capture: { snapshot: CaptureSnapshotDto; streamId: string },
  actorId: string,
  flagId: string,
  { reason }: FlagResolutionDto,
): Promise<FlagResolutionReceiptDto> {
  const batchId = capture.snapshot.id
  const flag = (await batchFlag(client, batchId, flagId)) ?? fail('flag_not_found', 404)
  if (!liveLots(capture.snapshot).has(flag.lot_id)) {
    fail('lot_retired')
  }
  if (flag.state !== 'open') {
    fail('flag_closed')
  }
  if (flag.kind === 'problem' && reason === undefined) {
    fail('reason_required', 422)
  }
  if (reason !== undefined && !storableText(reason)) {
    fail('invalid_reason', 422)
  }
  await updateFlagResolved(client, flagId, 'resolved', actorId, reason ?? null)
  await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
  return { flag_id: flagId, state: 'resolved' }
}

/** The operator's side of a batch's flags: the read and the command. */
export function operatorFlags(pool: Pool, config: ProcessingConfig) {
  return {
    flags: (batchId: string) =>
      transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        return openLotFlags(client, (await captureInTransaction(client, config, batchId)).snapshot)
      }),

    resolveFlag: (batchId: string, flagId: string, key: string, input: FlagResolutionDto) =>
      transaction(pool, (client) =>
        idempotent(
          client,
          commandScope(config, 'flag_resolve', `${batchId}:${flagId}`, key),
          input,
          async () => {
            const capture = await lockCaptureForInputs(client, config, batchId)
            return resolveLotFlag(client, capture, config.actorId, flagId, input)
          },
        ),
      ),
  }
}
