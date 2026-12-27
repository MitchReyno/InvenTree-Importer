import { testId } from '@invimport/contracts/testing'
import type { RecordFileRound } from '#/review/record-file-rounds.repository.ts'
import type { FilesChild, RecordFilesPass } from '#/review/runner/record-files-pass.service.ts'
import type { ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import { mediaManifestDigest } from '#/review/media/media-plan.ts'
import { ownedProfile } from './executor-run.ts'
import { ORIGIN, RUN } from './fake-executor.ts'
import type { Instead } from './fake-inventory.ts'
import { dispatchRow, fakeManualRun } from './fake-manual-run.ts'
import type { Tables } from './fake-tables.ts'
import { recordFilesRun } from './record-files-run.ts'

/** The approved round `selectNextRecordFileRound` picks from these rows, or none. */
function nextRound(tables: Tables, [deployment, target, context, wanted]: readonly unknown[]) {
  const [command] = tables.manual_prepare_command!
  const [approval] = tables.manual_approval!
  const dispatch = tables
    .manual_dispatch!.toSorted((a, b) => Number(a.sequence) - Number(b.sequence))
    .at(-1)
  const request = tables
    .executor_record_file_request!.toSorted((a, b) => Number(a.sequence) - Number(b.sequence))
    .at(-1)
  const due =
    command!.deployment_id === deployment &&
    command!.target_id === target &&
    command!.context_id === context &&
    (wanted === null || wanted === RUN.runId) &&
    ['finished', 'interrupted'].includes(String(dispatch?.state)) &&
    (!request ||
      request.state !== 'ended' ||
      Number(request.dispatch_sequence) < Number(dispatch!.sequence))
  return due
    ? [
        {
          run_id: RUN.runId,
          preparation_id: RUN.preparationId,
          round_number: '1',
          approved_at: new Date(String(approval!.created_at)),
          dispatch_sequence: String(dispatch!.sequence),
          request_id: (request?.id as string | undefined) ?? null,
          request_state: (request?.state as RecordFileRound['request_state']) ?? null,
          request_actor: (request?.actor_id as string | null | undefined) ?? null,
          stop_requested: (request?.stop_requested as boolean | undefined) ?? null,
        } satisfies RecordFileRound,
      ]
    : []
}

/**
 * A manual `/5` run of one new stock line, applied, with its files due. Its child is the real
 * sender on a fake InvenTree, both reading and writing the same rows.
 */
export async function recordFilesRound({
  instead,
  dispatch = { state: 'finished' },
  routes = [],
}: {
  instead?: Instead
  dispatch?: Parameters<typeof dispatchRow>[0]
  routes?: NonNullable<Parameters<typeof fakeManualRun>[0]>['routes']
} = {}) {
  // As `fakeManualRun` retains it: the batch has no photos, and its source's key is its ID.
  const files = await recordFilesRun({ makes: 'stock', photographed: false }, instead, (plan) => ({
    sourceId: plan.originalSourceKey,
    evidence: [],
    mediaInputsDigest: mediaManifestDigest(new Map()),
  }))
  await files.apply()
  const kept = Object.entries(files.tables).filter(([name]) => name.startsWith('executor_'))
  const run = fakeManualRun({
    plan: files.plan,
    dispatches: [dispatchRow(dispatch)],
    tables: {
      ...Object.fromEntries(kept),
      manual_preparation_record_basis: [
        {
          preparation_id: RUN.preparationId,
          basis_bytes: Buffer.from(files.input.basis),
          basis_digest: Buffer.from(files.plan.recordFiles.basisDigest, 'hex'),
        },
      ],
    },
    keys: { manual_preparation_record_basis: ['preparation_id'] },
    routes: [
      ...routes!,
      {
        match: 'JOIN manual_preparation_record_basis b',
        reply: (values) => nextRound(run.tables, values),
      },
    ],
  })
  const config: ManualRunnerConfig = {
    runnerDatabaseUrl: 'postgresql://runner:x@127.0.0.1:1/intake',
    schedulerDatabaseUrl: 'postgresql://scheduler:x@127.0.0.1:1/intake',
    applyDatabaseUrl: 'postgresql://apply:x@127.0.0.1:1/intake',
    gateRoot: '/nowhere/gate',
    deploymentId: files.plan.deploymentId,
    profile: ownedProfile(ORIGIN, files.plan),
  }
  const started: unknown[] = []
  /** A child that sends the files in this process, and stops as the real one does. */
  const start: NonNullable<RecordFilesPass['start']> = async (input): Promise<FilesChild> => {
    started.push(input)
    let stopped = false
    const completed = files.send({ stopped: () => stopped }, input.recordFiles)
    return {
      completed,
      stop: async () => {
        stopped = true
        return completed
      },
    }
  }
  const pass: RecordFilesPass = {
    pool: run.pool,
    config,
    stopping: () => false,
    checkWriter: async () => undefined,
    start,
  }
  return {
    ...run,
    faults: files.faults,
    uploads: files.uploads,
    reasons: files.reasons,
    pass,
    started,
    requests: () => run.tables.executor_record_file_request!,
    /** Queues the round's next dispatch, as a recovery leaves it. */
    queueNext() {
      const sequence = run.dispatches().length + 1
      const recoveryId = testId('9', 90 + sequence)
      run.tables.executor_supported_recovery!.push({
        id: recoveryId,
        run_id: RUN.runId,
        operation_key: files.plan.operations[0]!.operationKey,
        kind: 'verify_effect',
        cancel_version: String(run.tables.executor_cancel!.length),
      })
      const next = dispatchRow({ sequence, recoveryIds: [recoveryId] })
      run.dispatches().push(next)
      run.tables.outbox!.push({ ...run.tables.outbox![0], command_id: next.command_id })
      return next
    },
  }
}
