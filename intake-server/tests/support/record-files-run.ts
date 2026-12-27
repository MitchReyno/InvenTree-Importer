import { encodeRecordBasis } from '#/execution/record-files/basis.ts'
import {
  sendRecordFiles,
  type RecordFilesInput,
} from '#/execution/record-files/record-files-apply.service.ts'
import { latestFiles, runFiles } from '#/execution/record-files/record-files.service.ts'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { effectsRun } from './effects-run.ts'
import { RUN } from './fake-executor.ts'
import type { Call, Instead, Reply } from './fake-inventory.ts'
import { id } from './effects-run-plan.ts'
import { newRecordsPlan, type NewRecords } from './new-records-plan.ts'
import { recordBasis } from './record-files.ts'

/** A `/5` run and the files its round is due, sent as the runner's child sends them. */
export async function recordFilesRun(
  records: NewRecords = { makes: 'stock' },
  instead?: Instead,
  changes: (plan: EffectsPlan) => Partial<EffectsPlan> = () => ({}),
) {
  const planned = newRecordsPlan({ version: 5, ...records })
  const changed = { ...planned.plan, ...changes(planned.plan) }
  const basis = encodeRecordBasis(recordBasis(changed))
  const plan = { ...changed, recordFiles: { basisDigest: basis.digest.toString('hex') } }
  /** Answers instead of the usual reply while the files are being sent. */
  const faults: { instead: Instead } = { instead: () => undefined }
  const run = await effectsRun(plan, (call) => faults.instead(call) ?? instead?.(call))
  const input: RecordFilesInput = {
    requestId: id(921),
    round: '1',
    approvedAt: '2026-12-02T00:00:00.000Z',
    basis: basis.bytes.toString('utf8'),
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

/** Answers the first call of `method`, or its `nth`, in another way. */
export function onCall(method: string, reply: Reply | 'drop', nth = 1): Instead {
  let seen = 0
  return ([called]: Call) => {
    seen += Number(called === method)
    return called === method && seen === nth ? reply : undefined
  }
}
