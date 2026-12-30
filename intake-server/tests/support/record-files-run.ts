import { encodeRecordBasis } from '#/execution/record-files/basis.ts'
import {
  sendRecordFiles,
  type RecordFilesInput,
} from '#/execution/record-files/record-files-apply.service.ts'
import { latestFiles, runFiles } from '#/execution/record-files/record-files.service.ts'
import { assert } from 'vitest'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { mediaManifestDigest } from '#/review/media/media-plan.ts'
import { effectsRun } from './effects-run.ts'
import { RUN } from './fake-executor.ts'
import { onCreate, type Call, type Fields, type Instead, type Reply } from './fake-inventory.ts'
import type { Tables } from './fake-tables.ts'
import { id } from './effects-run-plan.ts'
import { newRecordsPlan, type NewRecords as Records } from './new-records-plan.ts'
import { recordBasis } from './record-files.ts'

interface NewRecords extends Records {
  /** As `fakeManualRun` retains the plan: the batch has no photos, and its source's key is its ID. */
  manual?: boolean
}

/** What applying a run left: the executor's rows, and InvenTree's records and files. */
interface Left {
  tables: Tables
  rowsWritten: number
  records: [string, Fields][]
  files: [string, Buffer][]
}

/** A `/5` run and the files its round is due, sent as the runner's child sends them. */
export async function recordFilesRun(
  { manual = false, ...records }: NewRecords = { makes: 'stock' },
  instead?: Instead,
  left?: Left,
) {
  const planned = newRecordsPlan({ version: 5, ...records })
  const { originalSourceKey: sourceId } = planned.plan
  const mediaInputsDigest = mediaManifestDigest(new Map())
  const changed = {
    ...planned.plan,
    ...(manual ? { sourceId, evidence: [], mediaInputsDigest } : {}),
  }
  const basis = encodeRecordBasis(recordBasis(changed))
  const plan = { ...changed, recordFiles: { basisDigest: basis.digest.toString('hex') } }
  /** Answers instead of the usual reply while the files are being sent. */
  const faults: { instead: Instead } = { instead: () => undefined }
  const run = await effectsRun(
    plan,
    (call) => faults.instead(call) ?? instead?.(call),
    left && { tables: left.tables, rowsWritten: left.rowsWritten },
  )
  for (const [key, record] of left?.records ?? []) {
    run.inventory.records.set(key, record)
  }
  for (const [path, bytes] of left?.files ?? []) {
    run.inventory.files.set(path, bytes)
  }
  const input: RecordFilesInput = {
    requestId: id(921),
    round: '1',
    approvedAt: '2026-12-02T00:00:00.000Z',
    basis: basis.bytes.toString('utf8'),
    archive: null,
  }
  return {
    ...run,
    ...planned,
    plan,
    faults,
    input,
    send: (changes: Partial<ApplyDependencies> = {}, given: Partial<RecordFilesInput> = {}) =>
      sendRecordFiles(
        { ...run.deps, ...changes },
        RUN.runId,
        { ...input, ...given },
        run.inventory.transport,
      ),
    files: () => runFiles(run.pool, RUN.runId),
    /** Each record's latest file by its model, and why it isn't attached. */
    reasons: async () =>
      latestFiles(await runFiles(run.pool, RUN.runId)).map(({ recordModel, state }) => [
        recordModel,
        state.reason,
      ]),
    uploads: () => run.inventory.calls.filter(([method]) => method === 'sendRecordFile'),
  }
}

/** Copies of what was left, which a test may change; bytes are never changed in place. */
const copied = ({ tables, rowsWritten, records, files }: Left): Left => ({
  tables: Object.fromEntries(
    Object.entries(tables).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]),
  ),
  rowsWritten,
  records: records.map(([key, record]) => [key, { ...record }]),
  files: [...files],
})

/** What each round applied in this process left, by what was asked for. */
const APPLIED = new Map<string, Left>()

/**
 * `recordFilesRun` once applied, with InvenTree's first create of stock answered as `firstStock`
 * says. Applying reads the whole plan at each step, so each round is applied once, and every run
 * of it starts from copies of what that left.
 */
export async function appliedFilesRun(records?: NewRecords, firstStock?: Reply | 'drop') {
  const key = JSON.stringify([records, firstStock])
  const left = APPLIED.get(key) ?? (await applied(records, firstStock))
  APPLIED.set(key, left)
  return recordFilesRun(records, undefined, copied(left))
}

async function applied(records?: NewRecords, firstStock?: Reply | 'drop'): Promise<Left> {
  const run = await recordFilesRun(records, onCreate('create_stock', firstStock))
  const { state } = await run.apply()
  assert.strictEqual(state === 'settled_complete', firstStock === undefined, state)
  return {
    tables: run.tables,
    rowsWritten: run.rowsWritten(),
    records: [...run.inventory.records],
    files: [...run.inventory.files],
  }
}

/** Answers the first call of `method`, or its `nth`, in another way. */
export function onCall(method: string, reply: Reply | 'drop', nth = 1): Instead {
  let seen = 0
  return ([called]: Call) => {
    seen += Number(called === method)
    return called === method && seen === nth ? reply : undefined
  }
}
