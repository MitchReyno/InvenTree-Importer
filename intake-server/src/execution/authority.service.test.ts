import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import {
  fakeExecutor,
  journalCreate,
  MEDIA_PLAN,
  RUN,
  STOCK_PLAN,
  stockLine,
  type FakeExecutor,
} from '#test/support/fake-executor.ts'
import {
  cancelRun,
  checkDeployment,
  loadRun,
  lockRun,
  reserveApprovedStock,
  retainOriginalSource,
  selectRecovery,
  snapshot,
} from './authority.service.ts'
import { encodeExecutablePlan } from './media-plan.ts'
import { encodePlan, stockBytes } from './plan.ts'

const [FIRST, SECOND] = [testId('c', 1), testId('c', 2)]
const INTENT = testId('9', 1)
const input = { ...RUN, ...encodePlan(STOCK_PLAN) }

/** Approves the plan in a database where nothing is approved, unless `state` says otherwise. */
async function approve(state: FakeExecutor = {}, changes: Partial<typeof input> = {}) {
  const db = fakeExecutor({ approved: false, activeRun: null, ...state })
  const receipt = await reserveApprovedStock(db.client, { ...input, ...changes })
  return { ...db, receipt }
}
/** A run whose stock lines went as `creates` say. */
function ran(...creates: Parameters<typeof journalCreate>[2][]) {
  const db = fakeExecutor()
  creates.forEach((create, index) => {
    journalCreate(db.tables, testId('c', index + 1), create)
  })
  return db
}

/** What a route answers for one of these: its status and code, not only its message. */
const refused = (code: string) => ({ code, statusCode: 409 })

describe('authority.service', () => {
  describe('approving a plan', () => {
    test('reserves its source for one run, which reads back whole', async () => {
      const { client, tables, receipt } = await approve()

      assert.deepEqual(receipt, {
        runId: RUN.runId,
        commandId: RUN.commandId,
        approvalId: RUN.approvalId,
      })
      assert.strictEqual(tables.executor_guard![0]!.active_run, RUN.runId)
      assert.deepEqual(
        tables.outbox!.map((row) => row.command_id),
        [RUN.commandId],
      )
      const run = await loadRun(client, RUN.runId)
      assert.deepEqual(run.plan, STOCK_PLAN)
      assert.strictEqual((await snapshot(client, RUN.runId)).state, 'queued')
    })

    test('again under one preparation gives the first receipt', async () => {
      const { client, tables, receipt } = await approve()
      const again = { ...input, runId: testId('7', 1), approvalId: testId('7', 2) }

      assert.deepEqual(await reserveApprovedStock(client, again), receipt)
      assert.lengthOf(tables.executor_run!, 1)
      await expect(
        reserveApprovedStock(client, { ...again, actorId: testId('7', 3) }),
      ).rejects.toThrow('approval_payload_conflict')
    })

    test('is refused while the source belongs to another run', async () => {
      const other = { ...input, preparationId: testId('7', 4) }
      const { client } = await approve()

      await expect(reserveApprovedStock(client, other)).rejects.toMatchObject(
        refused('source_reserved'),
      )
    })

    test('is refused when a line was approved before, or an earlier run is unsettled', async () => {
      const other = { ...input, preparationId: testId('7', 4) }
      const settled = ran({ id: INTENT }, { id: testId('9', 2), remotePk: '7102' })
      const unknown = ran({ id: INTENT, certainty: 'unknown' })
      for (const { tables } of [settled, unknown]) {
        tables.executor_guard![0]!.active_run = null
      }

      await expect(reserveApprovedStock(settled.client, other)).rejects.toMatchObject(
        refused('original_contribution_already_approved'),
      )
      await expect(reserveApprovedStock(unknown.client, other)).rejects.toMatchObject(
        refused('source_history_unsettled'),
      )
    })

    test('needs its source enrolled and its target on the plan’s context', async () => {
      await expect(approve({ tables: { executor_source: [] } })).rejects.toThrow(
        'original_source_authority_missing',
      )
      const moved = {
        id: STOCK_PLAN.targetId,
        current_context_id: testId('b', 9),
        profile: 'owned-disposable',
      }
      await expect(approve({ tables: { target: [moved] } })).rejects.toMatchObject(
        refused('deployment_binding_mismatch'),
      )
    })
  })

  test('a plan with files needs the batch they came from', async () => {
    const { client, tables } = fakeExecutor({
      plan: MEDIA_PLAN,
      approved: false,
      activeRun: null,
      // `sourceBatch` finds no batch of the source; the rest of the read is the real path.
      routes: [{ match: /capture_batch/, reply: () => [] }],
    })

    await expect(
      reserveApprovedStock(client, { ...RUN, ...encodeExecutablePlan(MEDIA_PLAN) }),
    ).rejects.toThrow('media_source_authority_missing')
    assert.lengthOf(tables.executor_run!, 0)
  })

  test('an earlier plan is not approved for a designated server', async () => {
    const { client, tables } = fakeExecutor({ approved: false, activeRun: null })
    tables.executor_deployment![0]!.capability = 'inventree-effects/1'

    await expect(reserveApprovedStock(client, input)).rejects.toThrow('unsupported_capability')
  })

  test('a source keeps the original key it was enrolled with', async () => {
    const { client, tables } = fakeExecutor({ approved: false, tables: { executor_source: [] } })
    const source = { ...STOCK_PLAN, sourceId: testId('b', 7) }

    await retainOriginalSource(client, source)
    await retainOriginalSource(client, source)

    assert.lengthOf(tables.executor_source!, 1)
    await expect(
      retainOriginalSource(client, { ...source, originalSourceKey: testId('b', 8) }),
    ).rejects.toThrow('original_source_binding_conflict')
  })

  test('a plan runs only on the deployment it names, exactly', async () => {
    const { client } = fakeExecutor()

    assert.strictEqual((await checkDeployment(client, STOCK_PLAN)).id, STOCK_PLAN.deploymentId)
    for (const change of [
      { deploymentId: testId('b', 9) },
      { epoch: testId('b', 9) },
      { continuity: 'other' },
      { targetId: testId('b', 9) },
    ]) {
      await expect(checkDeployment(client, { ...STOCK_PLAN, ...change })).rejects.toMatchObject(
        refused('deployment_binding_mismatch'),
      )
    }
  })

  test('a run whose rows no longer agree is not loaded', async () => {
    for (const [table, change, code] of [
      ['command', { queue_name: 'other' }, 'command_authority_mismatch'],
      ['command', { actor_id: testId('7', 3) }, 'command_authority_mismatch'],
      ['executor_approval', { plan_bytes: Buffer.from('{}') }, 'retained_bytes_corrupt'],
      ['executor_operation', { contribution_key: testId('f', 9) }, 'operation_binding_mismatch'],
      ['executor_operation', { request_bytes: Buffer.from('{}') }, 'retained_bytes_corrupt'],
    ] as const) {
      const { client, tables } = fakeExecutor()
      Object.assign(tables[table]![0]!, change)
      await expect(loadRun(client, RUN.runId), table).rejects.toThrow(code)
    }
    const { client, tables } = fakeExecutor()
    tables.executor_operation!.pop()
    await expect(loadRun(client, RUN.runId)).rejects.toThrow('operation_authority_missing')
    await expect(loadRun(client, testId('a', 9))).rejects.toThrow('run_authority_missing')
  })

  test('a line’s request must be its approved one, not only undamaged', async () => {
    const { client, tables } = fakeExecutor()
    const other = stockBytes({ ...stockLine(1), quantity: '11' })
    Object.assign(tables.executor_operation![0]!, {
      request_bytes: other,
      request_digest: sha256(other),
    })

    await expect(loadRun(client, RUN.runId)).rejects.toThrow('operation_bytes_mismatch')
  })

  test('a run with files needs their approval pins', async () => {
    const pinned = fakeExecutor({ plan: MEDIA_PLAN })
    const unpinned = fakeExecutor({
      plan: MEDIA_PLAN,
      tables: { media_approval_pin: [] },
    })
    const changed = fakeExecutor({ plan: MEDIA_PLAN })
    // The approval pinned another version than its plan names.
    changed.tables.media_approval_pin![0]!.id = testId('d', 9)

    assert.deepEqual((await loadRun(pinned.client, RUN.runId)).plan, MEDIA_PLAN)
    await expect(loadRun(unpinned.client, RUN.runId)).rejects.toThrow('approved_media_pin_missing')
    await expect(loadRun(changed.client, RUN.runId)).rejects.toThrow('approved_media_pin_changed')
  })

  test('a run is locked only while no other run holds its source', async () => {
    const free = fakeExecutor({ activeRun: null })
    const taken = fakeExecutor({ activeRun: testId('a', 9) })

    assert.strictEqual((await lockRun(free.client, RUN.runId)).runId, RUN.runId)
    await expect(lockRun(taken.client, RUN.runId)).rejects.toMatchObject(refused('source_reserved'))
    taken.tables.executor_guard = []
    await expect(lockRun(taken.client, RUN.runId)).rejects.toThrow('source_guard_missing')
  })

  describe('what a run has done', () => {
    const state = async (db: ReturnType<typeof ran>) => (await snapshot(db.client, RUN.runId)).state

    test('every line confirmed settles it, and any unknown needs recovery', async () => {
      const second = testId('9', 2)

      assert.strictEqual(await state(ran()), 'queued')
      assert.strictEqual(await state(ran({ id: INTENT })), 'settled_incomplete')
      assert.strictEqual(await state(ran({ id: INTENT }, { id: second })), 'settled_complete')
      assert.strictEqual(
        await state(ran({ id: INTENT }, { id: second, certainty: 'unknown' })),
        'recovery_required',
      )
      // An intent with no result may have been sent.
      assert.strictEqual(await state(ran({ id: INTENT, inFlight: true })), 'recovery_required')
    })

    test('an unknown create that named its item is attributed, not confirmed', async () => {
      const { client } = ran({
        id: INTENT,
        certainty: 'unknown',
        outcome: 'response',
        remotePk: '7101',
      })

      const read = await snapshot(client, RUN.runId)

      assert.deepEqual([read.confirmedStockIds, read.attributedStockIds], [[], ['7101']])
    })

    test('a line confirmed after an attempt that was never sent is confirmed', async () => {
      const { client, tables } = ran({ id: INTENT, certainty: 'none' })
      journalCreate(tables, FIRST, { id: testId('9', 2), attempt: 2 })

      const [line] = (await snapshot(client, RUN.runId)).operations

      assert.deepEqual(line, { operationKey: FIRST, certainty: 'confirmed', remotePk: '7101' })
    })

    test('a media run waits for its attachment too', async () => {
      const { client, tables } = fakeExecutor({ plan: MEDIA_PLAN })
      journalCreate(tables, FIRST, { id: INTENT })

      const read = await snapshot(client, RUN.runId)

      assert.strictEqual(read.state, 'settled_incomplete')
      assert.deepEqual(
        read.attachments.map((item) => item.certainty),
        ['none'],
      )
    })
  })

  test('a run is cancelled by the operator who approved it', async () => {
    const { client } = fakeExecutor()

    await expect(cancelRun(client, RUN.runId, testId('7', 3))).rejects.toThrow('run_actor_mismatch')
    await cancelRun(client, RUN.runId, RUN.actorId)

    const read = await snapshot(client, RUN.runId)
    assert.deepEqual([read.cancellationRequested, read.state], [true, 'settled_incomplete'])
  })

  describe('selecting a line to resume', () => {
    const recover = (db: ReturnType<typeof ran>, line = FIRST, actorId = RUN.actorId) =>
      selectRecovery(db.client, RUN.runId, line, actorId)

    test('takes the source back for a line never sent', async () => {
      const untouched = ran({ id: INTENT, certainty: 'none' })
      untouched.tables.executor_guard![0]!.active_run = null

      const resumed = await recover(untouched)
      const pending = await recover(untouched, SECOND)

      assert.deepEqual(
        untouched.tables.executor_recovery!.map((row) => [row.id, row.operation_key, row.kind]),
        [
          [resumed, FIRST, 'resume_no_effect'],
          [pending, SECOND, 'resume_pending'],
        ],
      )
      assert.strictEqual(untouched.tables.executor_guard![0]!.active_run, RUN.runId)
    })

    test('is refused for a line that was sent, or beside one that is unknown', async () => {
      await expect(recover(ran({ id: INTENT }))).rejects.toMatchObject(
        refused('create_not_recoverable'),
      )
      await expect(
        recover(ran({ id: INTENT, certainty: 'unknown' }), SECOND),
      ).rejects.toMatchObject(refused('create_not_recoverable'))
    })

    test('is refused for another operator’s run or a line it does not have', async () => {
      await expect(recover(ran(), FIRST, testId('7', 3))).rejects.toThrow('recovery_scope_mismatch')
      await expect(recover(ran(), stockLine(9).operationKey)).rejects.toThrow(
        'recovery_scope_mismatch',
      )
    })
  })
})
