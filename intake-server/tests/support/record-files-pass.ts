import {
  sendNextRecordFiles,
  type RecordFilesPass,
} from '#/review/runner/record-files-pass.service.ts'
import { applyInProcess, sendFilesInProcess } from './in-process-apply.ts'
import {
  attemptDispatch,
  readRun,
  startedDispatch,
  writer,
  type StartedDispatch,
} from './manual-dispatch.ts'
import type { ManualFixture } from './manual.ts'

type ChildOptions = NonNullable<Parameters<typeof sendFilesInProcess>[3]>

/** The runner's pass over `fixture`, whose child sends in this process under the apply role. */
export function sendFiles(
  fixture: ManualFixture,
  { checkpoint, profile, ...changes }: Partial<RecordFilesPass> & ChildOptions = {},
) {
  const pass: RecordFilesPass = {
    pool: fixture.runner.pool,
    config: fixture.runnerConfig,
    stopping: () => false,
    checkWriter: async () => undefined,
    start: async ({ runId, recordFiles }) => {
      let stopped = false
      const completed = sendFilesInProcess(fixture, runId, recordFiles, {
        checkpoint,
        profile,
        stopped: () => stopped,
      })
      return {
        completed,
        stop: async () => {
          stopped = true
          return completed
        },
      }
    },
    ...changes,
  }
  return sendNextRecordFiles(pass, new AbortController().signal)
}

/** Applies a dispatch and settles it as the runner does, in this process. */
export const applyDispatched = (fixture: ManualFixture, dispatch: StartedDispatch) =>
  attemptDispatch(fixture, dispatch, writer('ok'), undefined, {
    work: {
      apply: (_config, { runId, recoveryIds }) => applyInProcess(fixture, runId, { recoveryIds }),
      release: async () => undefined,
    },
  })

/** A round that was applied, so its files are due. */
export async function appliedRound(
  fixture: ManualFixture,
  approved?: Parameters<typeof startedDispatch>[1],
) {
  const dispatch = await startedDispatch(fixture, approved)
  await applyDispatched(fixture, dispatch)
  return dispatch
}

/** One of a round's two commands for its files, as its button sends it. */
export async function pressFiles(
  fixture: ManualFixture,
  runId: string,
  action: 'attach' | 'stop',
  revision?: string,
) {
  return fixture.http(`/runs/${runId}/${action}-record-files`, {
    expected_run_revision: revision ?? (await readRun(fixture, runId)).revision,
  })
}
