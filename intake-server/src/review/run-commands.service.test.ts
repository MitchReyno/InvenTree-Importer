import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { journalCreate, RUN } from '#test/support/fake-executor.ts'
import { BATCH, dispatchRow, fakeManualRun } from '#test/support/fake-manual-run.ts'
import { DISPATCH_QUEUE, RECOVERY_KIND, recoveryWorkflowId } from './recovery-command.ts'
import { runCommand } from './run-commands.service.ts'

const [FIRST, SECOND] = [testId('c', 1), testId('c', 2)]
const ACCEPTED = {
  run_id: RUN.runId,
  approval_id: RUN.approvalId,
  preparation_id: RUN.preparationId,
}
const CHANGED = ['manual_run_changed', { batch_id: BATCH, run_id: RUN.runId }]

type Input = Parameters<typeof runCommand>[4]
type World = Parameters<typeof fakeManualRun>[0]

function start(world?: World) {
  const run = fakeManualRun(world)
  const command = (
    action: Parameters<typeof runCommand>[5],
    input: Partial<Input> = {},
    key = 'key',
  ) =>
    runCommand(
      run.pool,
      run.config,
      RUN.runId,
      key,
      { expected_run_revision: '1', ...input },
      action,
    )
  return { ...run, command }
}

/** A run stopped after its first line, so its second can be recovered. */
function stopped() {
  const run = start({ dispatches: [dispatchRow({ state: 'interrupted' })] })
  journalCreate(run.tables, FIRST, { id: testId('9', 1) })
  return run
}

describe('run-commands.service', () => {
  describe('a start', () => {
    test('queues the run’s own approved command, selecting no recovery', async () => {
      const { command, dispatches, events } = start()

      assert.deepEqual(await command('start'), ACCEPTED)

      assert.lengthOf(dispatches(), 1)
      assert.deepInclude(dispatches()[0], {
        run_id: RUN.runId,
        command_id: RUN.commandId,
        state: 'queued',
      })
      assert.strictEqual(String(dispatches()[0]!.recovery_bytes), '[]')
      assert.deepEqual(events(), [CHANGED])
    })

    test('is one dispatch however often it is asked for', async () => {
      const { command, dispatches, events } = start()

      await command('start')
      assert.deepEqual(await command('start'), ACCEPTED, 'the same request')
      await expect(command('start', {}, 'another key')).rejects.toMatchObject({
        code: 'revision_conflict',
      })
      const now = { expected_run_revision: '2' }
      assert.deepEqual(await command('start', now, 'another key'), ACCEPTED)

      assert.lengthOf(dispatches(), 1)
      assert.lengthOf(events(), 1)
    })

    test('is refused once something may have been sent', async () => {
      const { command, dispatches, tables } = start()
      journalCreate(tables, FIRST, { id: testId('9', 1), certainty: 'unknown' })

      await expect(command('start')).rejects.toMatchObject({ code: 'original_recovery_required' })
      assert.lengthOf(dispatches(), 0)
    })
  })

  test('a command seen on another revision, or a key reused for another, changes nothing', async () => {
    const { command, dispatches, events } = start()

    await expect(command('start', { expected_run_revision: '2' })).rejects.toMatchObject({
      code: 'revision_conflict',
    })
    assert.lengthOf(dispatches(), 0)

    await command('start')
    await expect(command('start', { expected_run_revision: '2' })).rejects.toMatchObject({
      code: 'payload_conflict',
    })
    assert.lengthOf(events(), 1)
  })

  describe('a cancellation', () => {
    test('is recorded for the operator, and published', async () => {
      const { command, events, tables } = start({ dispatches: [dispatchRow()] })

      assert.deepEqual(await command('cancel'), ACCEPTED)

      assert.lengthOf(tables.executor_cancel!, 1)
      assert.deepInclude(tables.executor_cancel![0], {
        run_id: RUN.runId,
        actor_id: RUN.actorId,
      })
      assert.deepEqual(events(), [CHANGED])
    })

    test('of a finished run is accepted and does nothing', async () => {
      const { command, events, tables } = start()
      journalCreate(tables, FIRST, { id: testId('9', 1) })
      journalCreate(tables, SECOND, { id: testId('9', 2), remotePk: '7102' })

      assert.deepEqual(await command('cancel'), ACCEPTED)
      assert.lengthOf(tables.executor_cancel!, 0)
      assert.lengthOf(events(), 0)
    })
  })

  describe('a recovery', () => {
    test('queues a command of its own for exactly the chosen lines', async () => {
      const { command, dispatches, tables } = stopped()

      assert.deepEqual(await command('recover', { operation_keys: [SECOND] }), ACCEPTED)

      const [recovery] = tables.executor_recovery!
      assert.deepInclude(recovery, { run_id: RUN.runId, operation_key: SECOND })
      const queued = dispatches().at(-1)!
      assert.deepEqual(JSON.parse(String(queued.recovery_bytes)), [recovery!.id])
      const sent = tables.command!.at(-1)!
      assert.deepInclude(sent, {
        id: queued.command_id,
        kind: RECOVERY_KIND,
        queue_name: DISPATCH_QUEUE,
        workflow_id: recoveryWorkflowId(queued.id as string),
      })
      assert.deepInclude(JSON.parse(String(sent.payload_bytes)), {
        runId: RUN.runId,
        dispatchId: queued.id,
        recoveryIds: [recovery!.id],
      })
      assert.strictEqual(tables.outbox!.at(-1)!.command_id, sent.id)
    })

    test('is refused unless every chosen line is offered', async () => {
      for (const [input, name] of [
        [{}, 'nothing chosen'],
        [{ operation_keys: [FIRST] }, 'a line already made'],
        [{ operation_keys: [FIRST, SECOND] }, 'one of two not offered'],
        [{ operation_keys: [testId('c', 9)] }, 'a line of another run'],
        [{ operation_keys: [SECOND], effect_keys: [SECOND] }, 'two kinds at once'],
        [{ effect_keys: [SECOND] }, 'a stock line as an effect'],
        [{ assessment_keys: [SECOND] }, 'a stock line as a check'],
        [{ attachment_keys: [testId('e', 1)] }, 'an attachment it has not'],
      ] as const) {
        const { command, dispatches, tables } = stopped()

        await expect(command('recover', input as Partial<Input>), name).rejects.toMatchObject({
          code: 'create_not_recoverable',
        })
        assert.lengthOf(dispatches(), 1, name)
        assert.lengthOf(tables.executor_recovery!, 0, name)
      }
    })

    test('waits while the last dispatch may still run', async () => {
      const { command, tables } = start({ dispatches: [dispatchRow({ state: 'running' })] })
      journalCreate(tables, FIRST, { id: testId('9', 1) })

      await expect(command('recover', { operation_keys: [SECOND] })).rejects.toMatchObject({
        code: 'create_not_recoverable',
      })
    })
  })

  test('another operator’s run cannot be commanded', async () => {
    const { config, pool, tables } = start()
    const other = { ...config, actorId: testId('a', 9) }

    await expect(
      runCommand(pool, other, RUN.runId, 'key', { expected_run_revision: '1' }, 'cancel'),
    ).rejects.toMatchObject({ code: 'not_found' })
    assert.lengthOf(tables.executor_cancel!, 0)
  })

  describe('in sign-in mode', () => {
    /** Each command makes its own check, which `refuse` fails. */
    function signedIn(world?: World, { deployment = true, refuse = false } = {}) {
      const run = start(world)
      const config = { ...run.config, deploymentId: deployment ? testId('d', 1) : undefined }
      let checks = 0
      const check = async () => {
        checks += 1
        if (refuse) {
          throw new Error('refused')
        }
      }
      const command = (action: 'start' | 'cancel' | 'recover', input: Partial<Input> = {}) =>
        runCommand(
          run.pool,
          config,
          RUN.runId,
          action,
          { expected_run_revision: '1', ...input },
          action,
          check,
        )
      return { ...run, command, checks: () => checks }
    }

    test('a start checks access first, and a refusal queues nothing', async () => {
      const allowed = signedIn()
      assert.deepEqual(await allowed.command('start'), ACCEPTED)
      assert.deepEqual(await allowed.command('start'), ACCEPTED, 'repeating it needs no check')
      assert.strictEqual(allowed.checks(), 1)

      const refused = signedIn(undefined, { refuse: true })
      await expect(refused.command('start')).rejects.toThrow('refused')
      assert.lengthOf(refused.dispatches(), 0)
    })

    test('a server that can’t write starts and recovers nothing, but can cancel', async () => {
      const { command, checks, dispatches } = signedIn(undefined, { deployment: false })
      const unavailable = { code: 'run_writes_unavailable' }

      await expect(command('start')).rejects.toMatchObject(unavailable)
      await expect(command('recover', { operation_keys: [SECOND] })).rejects.toMatchObject(
        unavailable,
      )
      assert.lengthOf(dispatches(), 0)
      assert.deepEqual(await command('cancel'), ACCEPTED)
      assert.strictEqual(checks(), 0)
    })
  })
})
