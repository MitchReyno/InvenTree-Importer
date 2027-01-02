import type { Pool } from 'pg'
import { strictJson } from '@invimport/contracts/json'
import { selectWaitingDispatch } from '#/review/dispatches.repository.ts'
import { requireProcessFence, type ProcessFence } from '#/workers/process-lock.service.ts'
import type { DispatchSteps } from './dispatch-loop.ts'
import { interruptLeftFiles } from './record-files-pass.service.ts'
import {
  attemptManualDispatch,
  inspectClaimedDispatches,
  inspectionPermit,
  settleFailedDispatch,
  type DispatchWork,
  type ManualRunnerConfig,
} from './runner.service.ts'
import type { RunnerLifecycle } from './runner-lifecycle.ts'
import type { WriterTurns } from './writer-turns.ts'

type Queued = Awaited<ReturnType<typeof selectWaitingDispatch>>[number]

export interface RunnerStepsDeps {
  pool: Pool
  config: ManualRunnerConfig
  fence: ProcessFence
  turns: Pick<WriterTurns, 'dispatch'>
  lifecycle: Pick<RunnerLifecycle, 'stopping' | 'halt'>
  checkWriter: () => Promise<void>
  /** Replaceable only by controlled tests. */
  work?: DispatchWork
}

/** The steps of a real runner, each of which needs the runner's lock to commit. */
export function runnerSteps(deps: RunnerStepsDeps): DispatchSteps<Queued> {
  const { pool, config, fence, turns, lifecycle, checkWriter, work } = deps
  return {
    async recover() {
      await inspectClaimedDispatches(pool, config, { fence, work })
      await interruptLeftFiles(pool, config, inspectionPermit(config, fence))
    },
    next: async () => (await selectWaitingDispatch(pool, config))[0],
    attempt: (dispatch) =>
      turns.dispatch(async () =>
        attemptManualDispatch(
          pool,
          config,
          dispatch.workflowId,
          strictJson(dispatch.payloadBytes.toString('utf8')),
          { checkWriter, stopping: lifecycle.stopping, work, fence, halt: lifecycle.halt },
        ),
      ),
    refuse: (dispatch) =>
      settleFailedDispatch(
        pool,
        config,
        dispatch,
        (client) => requireProcessFence(client, fence, 'ownership'),
        work,
      ),
  }
}
