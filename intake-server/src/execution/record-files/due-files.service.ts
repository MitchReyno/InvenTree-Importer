import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { executorTransaction as transaction } from '#/execution/transaction.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { supportedStates, type SupportedState } from '#/execution/effects/effects-state.service.ts'
import { selectSupportedCreateAttempts } from '#/execution/effects/supported-journal.repository.ts'
import { selectNamedRecords } from '#/execution/effects/supported-recoveries.repository.ts'
import type { RecordBasis } from './basis.ts'
import { sha256 } from '#/digest.ts'
import { attachmentComment, recordFileDocument, type RoundApproval } from './document.ts'
import { archiveName } from './evidence-archive.ts'
import { outcomesDigest, statesByKey, writtenRecords, type StatesByKey } from './outcomes.ts'
import { insertRecordFile, selectConfirmedArchive } from './record-files.repository.ts'
import type { FileState } from './file-state.ts'
import { fileKey, latestFiles, runFiles, type JournalledFile } from './record-files.service.ts'

/** A record the round wrote to whose steps ended as no file of it says. */
function dueRecords(plan: EffectsPlan, states: StatesByKey, files: readonly JournalledFile[]) {
  return writtenRecords(plan, states).flatMap((record) => {
    const key = fileKey({ purpose: 'provenance', recordModel: record.model, recordPk: record.pk })
    const earlier = files.filter((file) => fileKey(file) === key)
    const digest = outcomesDigest(record, states)
    return earlier.at(-1)?.outcomesDigest.equals(digest) ? [] : [{ record, earlier, digest }]
  })
}

const unsettled = (states: readonly SupportedState[]) =>
  states.some((state) => state.certainty === 'unknown')

/**
 * Whether an archive of this list was ever confirmed on the order, whichever round sent it. So a
 * later round's archive never changes what an earlier round says.
 */
export async function archiveHeld(
  client: PoolClient,
  targetId: string,
  orderPk: string,
  listDigest: Buffer,
) {
  return (await selectConfirmedArchive(client, targetId, orderPk, listDigest)).length > 0
}

/** The archive a round's order is to have, from the round itself or an earlier one. */
interface OrderArchive {
  orderPk: string
  listDigest: Buffer
  /** An archive on the order has the same list, so the round sends none. */
  heldAlready: boolean
}

/**
 * The archive of the order a settled round wrote to; null for a round with none, or that has made
 * its one archive already.
 */
async function orderArchive(
  client: PoolClient,
  plan: EffectsPlan,
  states: StatesByKey,
  files: readonly JournalledFile[],
): Promise<OrderArchive | null> {
  const listed = plan.recordFiles?.archiveDigest
  const order = writtenRecords(plan, states).find(({ model }) => model === 'purchaseorder')
  if (!listed || !order || files.some(({ purpose }) => purpose === 'archive')) {
    return null
  }
  const listDigest = Buffer.from(listed, 'hex')
  const heldAlready = await archiveHeld(client, plan.targetId, order.pk, listDigest)
  return { orderPk: order.pk, listDigest, heldAlready }
}

/** A record's latest file from a round, or the one it is still due. */
export type RoundFile = Pick<JournalledFile, 'purpose' | 'recordModel' | 'recordPk'> &
  Pick<FileState, 'reason' | 'over'>

export interface RoundFiles {
  settled: boolean
  files: RoundFile[]
  /** An earlier round's archive on the order has the same list, so this one sends none. */
  archiveHeldAlready: boolean
}

/**
 * The files a round owes and has, one for each record and purpose. While a step's outcome is
 * unknown the round isn't settled and nothing more is due, so only those already made are listed.
 */
export async function roundFiles(
  client: PoolClient,
  runId: string,
  plan: EffectsPlan,
  states: readonly SupportedState[],
): Promise<RoundFiles> {
  const files = await runFiles(client, runId)
  const listed = new Map(
    latestFiles(files).map(({ purpose, recordModel, recordPk, state }): [string, RoundFile] => {
      const { reason, over } = state
      const file = { purpose, recordModel, recordPk, reason, over }
      return [fileKey(file), file]
    }),
  )
  if (unsettled(states)) {
    return { settled: false, files: [...listed.values()], archiveHeldAlready: false }
  }
  const settled = statesByKey(states)
  const archive = await orderArchive(client, plan, settled, files)
  const owed = [
    ...dueRecords(plan, settled, files).map(({ record: { model, pk } }) => ({
      purpose: 'provenance' as const,
      recordModel: model,
      recordPk: pk,
    })),
    ...(archive && !archive.heldAlready
      ? [
          {
            purpose: 'archive' as const,
            recordModel: 'purchaseorder' as const,
            recordPk: archive.orderPk,
          },
        ]
      : []),
  ]
  for (const file of owed) {
    listed.set(fileKey(file), { ...file, reason: 'not_sent', over: false })
  }
  return {
    settled: true,
    files: [...listed.values()],
    archiveHeldAlready: archive?.heldAlready ?? false,
  }
}

/**
 * Keeps the bytes of every provenance file the round is due, all of them before any is sent. Returns
 * false, keeping none, while a step's outcome is unknown: a file could then say what a later check
 * denies.
 */
export async function keepDueFiles(
  client: PoolClient,
  plan: EffectsPlan,
  basis: RecordBasis,
  approval: RoundApproval,
  requestId: string,
): Promise<boolean> {
  const { runId } = approval
  const read = await supportedStates(client, runId, plan)
  if (unsettled(read)) {
    return false
  }
  const states = statesByKey(read)
  const due = dueRecords(plan, states, await runFiles(client, runId))
  if (!due.length) {
    return true
  }
  const attempts = await selectSupportedCreateAttempts(client, runId)
  const named = await selectNamedRecords(client, runId)
  const input = {
    plan,
    states,
    basis,
    approval,
    written: writtenRecords(plan, states),
    sentAt: new Map(
      attempts.flatMap((row) =>
        row.kind !== 'create' || row.outcome === 'proven_not_sent'
          ? []
          : [[row.operationKey, row.createdAt] as const],
      ),
    ),
    named: new Set(
      named.flatMap(({ operationKey, remotePk }) =>
        remotePk !== null && states.get(operationKey)?.remotePks[0] === remotePk
          ? [operationKey]
          : [],
      ),
    ),
  }
  for (const { record, earlier, digest } of due) {
    const follows = earlier.findLast((file) => file.state.maybeSent)
    const made = recordFileDocument(input, record, follows?.fileDigest.toString('hex') ?? null)
    await insertRecordFile(client, {
      id: randomUUID(),
      runId,
      requestId,
      purpose: 'provenance',
      recordModel: record.model,
      recordPk: record.pk,
      outcomesDigest: digest,
      followsId: follows?.id ?? null,
      name: made.name,
      comment: made.comment,
      fileBytes: made.bytes,
      fileDigest: made.digest,
    })
  }
  return true
}

/**
 * Keeps the archive a settled round owes its order, once `build` has made its zip. It is built only
 * when it is owed. A `build` that gives null leaves it owed.
 */
export async function keepDueArchive(
  pool: Pool,
  plan: EffectsPlan,
  { runId, requestId, batchName }: { runId: string; requestId: string; batchName: string },
  build: () => Promise<Buffer | null>,
): Promise<void> {
  const owed = await transaction(pool, async (client) => {
    const states = await supportedStates(client, runId, plan)
    const archive = await orderArchive(
      client,
      plan,
      statesByKey(states),
      await runFiles(client, runId),
    )
    return archive?.heldAlready ? null : archive
  })
  const bytes = owed && (await build())
  if (!owed || !bytes) {
    return
  }
  const fileDigest = sha256(bytes)
  await transaction(pool, (client) =>
    insertRecordFile(client, {
      id: randomUUID(),
      runId,
      requestId,
      purpose: 'archive',
      recordModel: 'purchaseorder',
      recordPk: owed.orderPk,
      outcomesDigest: owed.listDigest,
      followsId: null,
      name: archiveName(fileDigest),
      comment: attachmentComment(
        'Import evidence: ',
        batchName,
        ' - the photos and documents the import was made from',
      ),
      fileBytes: null,
      fileDigest,
    }),
  )
}
