import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import { testId } from '@invimport/contracts/testing'
import { canonicalRecord } from '@invimport/contracts/json'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { Pool } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { sessionCommandQueue, sessionHandlerVersion } from '#/processing/sessions/session-policy.ts'
import { MANUAL_WALL_START, manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import {
  executeSessionCommand,
  SESSION_RESUME_WORKFLOW,
  wakePendingSessions,
} from './session-execution.service.ts'
import type { SessionRunnerDeps } from './session-runner.service.ts'

useSystemClock()

const CONFIG = FAKE_BINDING as unknown as ProcessingConfig
const { actorId, targetContextId, targetId } = FAKE_BINDING
const session = (n: number) => testId('a', n)

describe('session-execution.service', () => {
  describe('a command the scheduler delivers', () => {
    const COMMAND = {
      schema_version: 'bench-intake-processing-command/5',
      job_id: testId('2', 1),
      attempt_id: session(1),
      input_id: testId('3', 1),
      input_sha256: 'a'.repeat(64),
      profile_id: 'shared-vm-agent/4',
      handler_version: 'processing/5',
      command_id: testId('4', 1),
    }
    const bytes = Buffer.from(canonicalRecord(COMMAND))
    /** What the scheduler delivers: the retained bytes, read. */
    const DELIVERED = JSON.parse(String(bytes)) as typeof COMMAND
    const ROW = {
      workflow: 'command:1',
      queue: sessionCommandQueue as string,
      handler: sessionHandlerVersion as string,
      actor: actorId,
      target: targetId,
      context: targetContextId,
      bytes,
      digest: sha256(bytes),
      attempt: session(1),
    }
    /**
     * Runs the command against its retained row. A turn that starts looks for its session, which
     * is not there, so `session_not_queued` says the command was accepted.
     */
    const run = (row: typeof ROW | undefined, payload: unknown = DELIVERED) => {
      const { pool } = fakePool([
        { match: /^(BEGIN|COMMIT|ROLLBACK)/, reply: () => [] },
        // `selectSessionCommand`
        {
          match: /^select "command"\."workflow_id"/,
          reply: ([id]) => (row && id === COMMAND.command_id ? [Object.values(row)] : []),
        },
        // `selectTurnSession`
        { match: /from "agent_session"/, reply: () => [] },
      ])
      const deps = { pool, config: CONFIG } as unknown as SessionRunnerDeps
      return executeSessionCommand(deps, 'command:1', payload, new AbortController().signal)
    }

    test('runs its turn when it is exactly the one retained', async () => {
      await expect(run(ROW)).rejects.toThrow('session_not_queued')
    })

    test('is refused where anything retained says otherwise', async () => {
      const changed = Buffer.from(canonicalRecord({ ...COMMAND, input_id: testId('3', 2) }))
      for (const change of [
        { workflow: 'command:2' },
        { queue: 'another-queue' },
        { handler: 'processing/4' },
        { actor: testId('9', 9) },
        { target: testId('9', 9) },
        { context: testId('9', 9) },
        { attempt: session(2) },
        { bytes: changed, digest: sha256(changed) },
      ]) {
        await expect(run({ ...ROW, ...change }), Object.keys(change).join()).rejects.toMatchObject({
          code: 'session_command_binding_invalid',
          statusCode: 422,
        })
      }
      await expect(run(undefined)).rejects.toMatchObject({
        code: 'session_command_binding_invalid',
      })
    })

    test('is refused when it is not a command, or its retained bytes are damaged', async () => {
      await expect(run(ROW, { ...DELIVERED, handler_version: 'processing/4' })).rejects.toThrow(
        'invalid_contract',
      )
      await expect(run({ ...ROW, digest: sha256('other') })).rejects.toThrow(
        'retained_bytes_corrupt',
      )
    })
  })

  describe('waking queued sessions', () => {
    const MINUTE = 60_000
    const BUCKET = Math.floor(MANUAL_WALL_START / MINUTE)
    const resume = (n: number, turns: number, bucket = BUCKET) =>
      `resume:${session(n)}:${turns}:${bucket}`

    /** Sessions queued after `turns` turns each, and what DBOS says of each workflow. */
    function world(t: Parameters<typeof useClock>[0], turns: number[]) {
      const time = manualClock()
      useClock(t, time.clock)
      const { pool, queries } = fakePool([
        // `selectModeOwedLineages`, `selectPendingGroups`: nothing idle has work
        { match: 'FROM public.processing_attempt_mode m', reply: () => [] },
        { match: 'JOIN public.processing_lot_group g', reply: () => [] },
        // `selectPendingLineages` and `selectCancelledIdleSessions`: nor a message or a cancellation
        { match: /^select distinct "agent_session"\."session_lineage_id"/, reply: () => [] },
        { match: /'?"agent_session"\."session_state" in \(/, reply: () => [] },
        // `selectWakeCandidates`, oldest first
        {
          match: /^select "agent_session"\."attempt_id", "agent_session"\."session_lineage_id"/,
          reply: (values) =>
            turns
              .slice(0, Number(values.at(-1)))
              .map((count, index) => [
                session(index + 1),
                testId('2', index + 1),
                String(count),
                `command:${index + 1}`,
              ]),
        },
      ])
      const statuses = new Map<string, string>()
      const enqueued: { id: string; attempt: unknown }[] = []
      const state = {
        /** Runs in place of an enqueue. */
        enqueue: null as ((id: string) => void) | null,
      }
      const scheduler = {
        getWorkflow: async (id: string) =>
          statuses.has(id) ? { status: statuses.get(id) } : undefined,
        enqueue: async (
          options: { workflowID: string; workflowName: string; queueName: string },
          attempt: unknown,
        ) => {
          assert.deepInclude(options, {
            workflowName: SESSION_RESUME_WORKFLOW,
            queueName: sessionCommandQueue,
            appVersion: sessionHandlerVersion,
          } as object)
          state.enqueue?.(options.workflowID)
          enqueued.push({ id: options.workflowID, attempt })
        },
      } as unknown as DBOSClient
      const wake = (limit?: number) =>
        wakePendingSessions(pool as unknown as Pool, CONFIG, scheduler, limit)
      return { enqueued, queries, state, statuses, wake }
    }

    test('queues a turn for one that has none, once a minute at most', async (t) => {
      const { enqueued, statuses, wake } = world(t, [2])

      assert.strictEqual(await wake(), 1)
      assert.deepEqual(enqueued, [{ id: resume(1, 2), attempt: session(1) }])

      for (const [id, status] of [
        [resume(1, 2), 'ENQUEUED'],
        [resume(1, 2), 'SUCCESS'],
        [resume(1, 2, BUCKET - 1), 'PENDING'],
      ] as const) {
        statuses.clear()
        statuses.set(id, status)
        assert.strictEqual(await wake(), 0, `${id} ${status}`)
      }

      statuses.clear()
      statuses.set(resume(1, 2, BUCKET - 1), 'SUCCESS')
      assert.strictEqual(await wake(), 1, 'the last minute’s has ended')
    })

    test('leaves a first turn to its command until that has ended', async (t) => {
      const { statuses, wake } = world(t, [0])

      assert.strictEqual(await wake(), 0, 'not delivered yet')
      statuses.set('command:1', 'PENDING')
      assert.strictEqual(await wake(), 0)
      statuses.set('command:1', 'ERROR')
      assert.strictEqual(await wake(), 1)
    })

    test('an enqueue that failed counts if its workflow was made', async (t) => {
      const { state, statuses, wake } = world(t, [1])
      state.enqueue = (id) => {
        statuses.set(id, 'ENQUEUED')
        throw new Error('reply lost')
      }
      assert.strictEqual(await wake(), 1)

      statuses.clear()
      state.enqueue = () => {
        throw new Error('scheduler_down')
      }
      await expect(wake()).rejects.toThrow('scheduler_down')
    })

    test('takes no more than it is asked to look at', async (t) => {
      const { enqueued, wake } = world(t, [1, 1, 1])

      assert.strictEqual(await wake(2), 2)
      assert.deepEqual(
        enqueued.map(({ attempt }) => attempt),
        [session(1), session(2)],
      )
    })
  })
})
