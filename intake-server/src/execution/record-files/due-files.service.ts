import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { supportedStates, type SupportedState } from '#/execution/effects/effects-state.service.ts'
import { selectSupportedCreateAttempts } from '#/execution/effects/supported-journal.repository.ts'
import { selectNamedRecords } from '#/execution/effects/supported-recoveries.repository.ts'
import type { RecordBasis } from './basis.ts'
import { recordFileDocument, type RoundApproval } from './document.ts'
import { outcomesDigest, statesByKey, writtenRecords, type StatesByKey } from './outcomes.ts'
import { insertRecordFile } from './record-files.repository.ts'
import type { FileState } from './file-state.ts'
import { fileRecord, latestFiles, runFiles, type JournalledFile } from './record-files.service.ts'

/** A record the round wrote to whose steps ended as no file of it says. */
function dueRecords(plan: EffectsPlan, states: StatesByKey, files: readonly JournalledFile[]) {
  return writtenRecords(plan, states).flatMap((record) => {
    const key = fileRecord({ recordModel: record.model, recordPk: record.pk })
    const earlier = files.filter((file) => fileRecord(file) === key)
    const digest = outcomesDigest(record, states)
    return earlier.at(-1)?.outcomesDigest.equals(digest) ? [] : [{ record, earlier, digest }]
  })
}

const unsettled = (states: readonly SupportedState[]) =>
  states.some((state) => state.certainty === 'unknown')

/** A record's latest file from a round, or the one it is still due. */
export type RoundFile = Pick<JournalledFile, 'recordModel' | 'recordPk'> &
  Pick<FileState, 'reason' | 'over'>

/**
 * The files a round owes and has, one for each record. While a step's outcome is unknown the round
 * isn't settled and nothing more is due, so only those already made are listed.
 */
export async function roundFiles(
  client: PoolClient,
  runId: string,
  plan: EffectsPlan,
  states: readonly SupportedState[],
): Promise<{ settled: boolean; files: RoundFile[] }> {
  const files = await runFiles(client, runId)
  const listed = new Map(
    latestFiles(files).map(({ recordModel, recordPk, state }): [string, RoundFile] => {
      const { reason, over } = state
      return [fileRecord({ recordModel, recordPk }), { recordModel, recordPk, reason, over }]
    }),
  )
  const settled = !unsettled(states)
  if (settled) {
    for (const { record } of dueRecords(plan, statesByKey(states), files)) {
      const due = { recordModel: record.model, recordPk: record.pk }
      listed.set(fileRecord(due), { ...due, reason: 'not_sent', over: false })
    }
  }
  return { settled, files: [...listed.values()] }
}

/**
 * Keeps the bytes of every file the round is due, all of them before any is sent. Returns false,
 * keeping none, while a step's outcome is unknown: a file could then say what a later check denies.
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
