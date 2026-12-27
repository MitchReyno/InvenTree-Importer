import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { mediaManifestDigest } from './media/media-plan.ts'
import { requestFiles } from '#/execution/record-files/record-file-requests.service.ts'
import { retainSupportedIndex } from '#/execution/effects/effects-index.service.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { onCreate } from '#test/support/fake-inventory.ts'
import { recordFilesRound } from '#test/support/record-files-round.ts'
import { journalCreate, RUN } from '#test/support/fake-executor.ts'
import { BATCH, dispatchRow, fakeManualRun } from '#test/support/fake-manual-run.ts'
import { DISPATCH_QUEUE, RECOVERY_KIND, recoveryWorkflowId } from './recovery-command.ts'
import { manualRunSnapshot } from './runs.service.ts'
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

    test('stops the round’s provenance files, if any are being sent', async () => {
      const round = await recordFilesRound({
        instead: onCreate('create_stock', { status: 400, body: {} }),
      })
      await requestFiles(round.client, RUN.runId, null, 1n)
      const { revision } = await manualRunSnapshot(round.client, round.config, RUN.runId)

      await runCommand(
        round.pool,
        round.config,
        RUN.runId,
        'key',
        { expected_run_revision: revision },
        'cancel',
      )

      assert.isTrue(round.requests()[0]!.stop_requested)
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

  describe('an answer for a stock item whose create was lost', () => {
    const { plan: planned, keys } = newRecordsPlan({ makes: 'stock' })
    // As `fakeManualRun` retains it: the batch has no photos, and its source's key is its ID.
    const plan = {
      ...planned,
      sourceId: planned.originalSourceKey,
      evidence: [],
      mediaInputsDigest: mediaManifestDigest(new Map()),
    }
    const LOST = keys.stock
    const SENT_AT = '2026-01-01T00:00:00.000Z'

    /** A run that stopped on its second line's create, `minutes` after sending it. */
    async function lost(t: TestContext, minutes: number, state = 'interrupted') {
      const time = manualClock(undefined, new Date(SENT_AT).getTime() + minutes * 60_000)
      useClock(t, time.clock)
      const run = start({ plan, dispatches: [dispatchRow({ state })] })
      await retainSupportedIndex(run.client, RUN.runId, plan)
      const operation = run.tables.executor_supported_operation!.find(
        (row) => row.operation_key === LOST,
      )!
      const intent = { id: testId('9', 1), run_id: RUN.runId, operation_key: LOST }
      run.tables.executor_supported_intent!.push({
        ...intent,
        kind: 'create',
        sequence: 1,
        request_bytes: operation.request_bytes,
        request_digest: operation.request_digest,
        created_at: SENT_AT,
      })
      run.tables.executor_supported_result!.push({
        intent_id: intent.id,
        outcome: 'transport_loss',
        status: null,
        response_bytes: null,
        response_digest: null,
      })
      run.tables.executor_supported_effect!.push({
        intent_id: intent.id,
        run_id: RUN.runId,
        operation_key: LOST,
        certainty: 'unknown',
        remote_pks: [],
      })
      return run
    }
    const NAMED = { effect_key: LOST, answer: { kind: 'name_record', remote_pk: '7101' } } as const
    const NOT_MADE = {
      effect_key: LOST,
      answer: { kind: 'settle_not_made', not_these: [] as string[] },
    } as const

    test('queues that answer alone, keeping what it names', async (t) => {
      for (const [input, kept] of [
        [NAMED, { kind: 'name_record', remote_pk: '7101' }],
        [NOT_MADE, { kind: 'settle_not_made', remote_pk: null }],
      ] as const) {
        const run = await lost(t, 6)

        assert.deepEqual(await run.command('recover', input), ACCEPTED)

        const [recovery, ...others] = run.tables.executor_supported_recovery!
        assert.isEmpty(others)
        assert.deepInclude(recovery, { operation_key: LOST, ...kept })
        assert.strictEqual(
          String(run.dispatches().at(-1)!.recovery_bytes),
          JSON.stringify([recovery!.id]),
        )
      }
    })

    test('is refused with its reason where the run can’t take it', async (t) => {
      const early = await lost(t, 4)
      await expect(early.command('recover', NOT_MADE)).rejects.toMatchObject({
        code: 'effect_answer_not_offered',
      })
      const run = await lost(t, 6)
      for (const [input, code] of [
        [{ ...NAMED, effect_key: keys.newStock }, 'effect_answer_not_offered'],
        [
          { ...NOT_MADE, answer: { kind: 'settle_not_made', not_these: ['7101'] } },
          'matching_stock_changed',
        ],
        [
          { ...NAMED, answer: { kind: 'keep_as_found', remote_pk: '7101' } },
          'effect_answer_not_offered',
        ],
      ] as const) {
        await expect(
          run.command('recover', input as Partial<Input>, JSON.stringify(input)),
        ).rejects.toMatchObject({ code })
      }
      assert.isEmpty(run.tables.executor_supported_recovery!)
    })

    test('isn’t taken while the run is still sending', async (t) => {
      const run = await lost(t, 6, 'running')

      await expect(run.command('recover', NAMED)).rejects.toMatchObject({
        code: 'effect_answer_not_offered',
      })
    })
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
