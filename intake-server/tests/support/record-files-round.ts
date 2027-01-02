import { testId } from '@invimport/contracts/testing'
import type { RecordFileRound } from '#/review/record-file-rounds.repository.ts'
import {
  sendNextRecordFiles,
  type FilesChild,
  type RecordFilesPass,
} from '#/review/runner/record-files-pass.service.ts'
import type { ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import { ownedProfile } from './executor-run.ts'
import { ORIGIN, RUN } from './fake-executor.ts'
import type { Reply } from './fake-inventory.ts'
import { dispatchRow, fakeManualRun } from './fake-manual-run.ts'
import type { Tables } from './fake-tables.ts'
import { appliedFilesRun } from './record-files-run.ts'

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
 * A manual run of one new stock line, applied, with its files due. Its child is the real
 * sender on a fake InvenTree, both reading and writing the same rows.
 */
export async function recordFilesRound({
  firstStock,
  dispatch = { state: 'finished' },
  routes = [],
}: {
  /** What InvenTree answered the first create of stock, if not that it was made. */
  firstStock?: Reply | 'drop'
  dispatch?: Parameters<typeof dispatchRow>[0]
  routes?: NonNullable<Parameters<typeof fakeManualRun>[0]>['routes']
} = {}) {
  const files = await appliedFilesRun(
    { makes: 'stock', photographed: false, manual: true },
    firstStock,
  )
  const kept = Object.entries(files.tables).filter(([name]) => name.startsWith('executor_'))
  const run = fakeManualRun({
    plan: files.plan,
    dispatches: [dispatchRow(dispatch)],
    tables: {
      ...Object.fromEntries(kept),
      manual_preparation_archive: [],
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
      const workflow_id = `recovery:${next.id}`
      run.tables.command!.push({ ...run.tables.command![0], id: next.command_id, workflow_id })
      return next
    },
  }
}

/** A child that runs until it is told to stop, then ends as `ended`. */
export function heldChild(ended: 'sent' | 'gave_way' = 'gave_way') {
  let resolve = (_result: { ended: typeof ended }) => {}
  const promise = new Promise<{ ended: typeof ended }>((completed) => {
    resolve = completed
  })
  let stops = 0
  return {
    stops: () => stops,
    start: async (): Promise<FilesChild> => ({
      completed: promise,
      stop: async () => {
        stops += 1
        resolve({ ended })
      },
    }),
  }
}

export const going = () => new AbortController().signal
export type FilesRound = Awaited<ReturnType<typeof recordFilesRound>>
/** One pass of the runner over the round's files. */
export const sendRoundFiles = (
  { pass }: FilesRound,
  changes: Partial<FilesRound['pass']> = {},
  stop = going(),
) => sendNextRecordFiles({ ...pass, ...changes }, stop)
/** The sequence of the round's last dispatch. */
export const latestDispatch = (round: FilesRound) => BigInt(round.dispatches().length)

/** How each request for the round's files ended, or its state. */
export const ends = ({ requests }: FilesRound) => requests().map((row) => row.end_code ?? row.state)
