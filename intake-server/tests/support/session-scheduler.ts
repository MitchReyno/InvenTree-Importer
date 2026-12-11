import type { TestContext } from 'node:test'
import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import { runSessionTurn, type SessionRunnerDeps } from '#/agents/session/session-runner.ts'
import {
  executeSessionCommand,
  SESSION_RESUME_WORKFLOW,
} from '#/agents/session/session-execution.ts'

export interface ScheduledWorkflow {
  workflowID: string
  workflowName: string
  queueName: string
  applicationVersion: string
  workflowClassName: string
  input: unknown[]
  status: 'ENQUEUED' | 'PENDING' | 'SUCCESS' | 'ERROR'
}

/**
 * The scheduler as the dispatcher and the sweep use it, over `DBOSClient`
 * (`@dbos-inc/dbos-sdk` `dist/src/client.js`):
 * - `enqueue` records an `ENQUEUED` workflow under its ID; an ID already recorded under the same
 *   name is kept as it is (`initWorkflowStatus`), one under another name refuses.
 * - `getWorkflow` returns the recorded status, or undefined for an ID never enqueued; the sweep's
 *   `liveWorkflow` (`src/agents/session/session-execution.ts`) counts `PENDING` and `ENQUEUED`
 *   as live, and the dispatcher's `workflowConflict` (`src/workers/delivery.ts`) reads the name,
 *   version, queue and input.
 * - Only `run` executes a workflow, as the worker's registered `intakeCommand` and
 *   `sessionResume` do (`src/agents/session/session-worker-main.ts`): `PENDING` while it runs,
 *   then `SUCCESS`, or `ERROR` if it throws. Statuses are retained, as DBOS retains them.
 */
export class ScriptedScheduler {
  readonly workflows: ScheduledWorkflow[] = []

  client() {
    return {
      enqueue: async (
        options: {
          workflowID: string
          workflowName: string
          queueName: string
          appVersion: string
        },
        ...input: unknown[]
      ) => {
        const existing = this.find(options.workflowID)
        if (existing) {
          if (existing.workflowName !== options.workflowName) {
            throw new Error('conflicting_workflow')
          }
          return
        }
        this.workflows.push({
          workflowID: options.workflowID,
          workflowName: options.workflowName,
          queueName: options.queueName,
          applicationVersion: options.appVersion,
          workflowClassName: '',
          input,
          status: 'ENQUEUED',
        })
      },
      getWorkflow: async (workflowID: string) => this.find(workflowID),
    } as unknown as DBOSClient
  }

  find(workflowID: string) {
    return this.workflows.find((workflow) => workflow.workflowID === workflowID)
  }

  /** Enqueued workflows, oldest first, as the queue hands them out. */
  enqueued() {
    return this.workflows.filter((workflow) => workflow.status === 'ENQUEUED')
  }

  /** The attempt a workflow runs: a command's payload names it, a resume is given it. */
  static attemptOf(workflow: ScheduledWorkflow) {
    if (workflow.workflowName === SESSION_RESUME_WORKFLOW) {
      return workflow.input[0] as string
    }
    return (workflow.input[0] as { attempt_id: string }).attempt_id
  }

  async run(workflow: ScheduledWorkflow, deps: SessionRunnerDeps) {
    workflow.status = 'PENDING'
    const signal = new AbortController().signal
    try {
      const outcome =
        workflow.workflowName === SESSION_RESUME_WORKFLOW
          ? await runSessionTurn(deps, ScriptedScheduler.attemptOf(workflow), signal)
          : await executeSessionCommand(deps, workflow.workflowID, workflow.input[0], signal)
      workflow.status = 'SUCCESS'
      return outcome
    } catch (error) {
      workflow.status = 'ERROR'
      throw error
    }
  }
}

/** `Date.now` stepped forward on demand, so the sweep's one-minute wake bucket can turn over. */
export function steppedClock(t: TestContext) {
  const realNow = Date.now
  let offset = 0
  Date.now = () => realNow() + offset
  t.after(() => {
    Date.now = realNow
  })
  return {
    advance: (ms: number) => {
      offset += ms
    },
  }
}
