import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { ManualPreviewDto, ManualRunDto } from '@invimport/contracts'
import { manualFixture } from '#test/support/manual.ts'
import { executeManualDispatch } from './runner/runner.service.ts'

useSystemClock()

describe('manual', () => {
  async function reviewedPreparation(
    fixture: Awaited<ReturnType<typeof manualFixture>>,
    batchId: string,
    revision: string,
    lotId: string,
  ) {
    const scope = { expected_batch_revision: revision, selected_lot_ids: [lotId] }
    const reviewed = await fixture.http(`/batches/${batchId}/reviews`, scope)
    assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
    const prepared = await fixture.http(`/batches/${batchId}/preparations`, scope)
    assert.strictEqual(prepared.status, 200, JSON.stringify(prepared.value))
    assert.strictEqual(prepared.value.status, 'prepared', JSON.stringify(prepared.value))
    return prepared.value.preparation as ManualPreviewDto
  }
  function approval(preview: ManualPreviewDto) {
    return {
      preparation_id: preview.id,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: preview.selected_lot_ids,
      expected_target_revision: preview.target_revision,
    }
  }
  async function applyRequested(fixture: Awaited<ReturnType<typeof manualFixture>>, runId: string) {
    const before = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
    const requested = await fixture.http(`/runs/${runId}/start`, {
      expected_run_revision: before.revision,
    })
    assert.strictEqual(requested.status, 200, JSON.stringify(requested.value))
    const command = (
      await fixture.db.pool.query(
        'SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1',
        [runId],
      )
    ).rows[0]
    return executeManualDispatch(
      fixture.runner.pool,
      fixture.runnerConfig,
      command.workflow_id,
      JSON.parse(command.payload_bytes.toString('utf8')),
    )
  }

  test('manual HTTP/PG approval selects only A, retains original authority through restart and later B, never replenishes deleted stock', async () => {
    const fixture = await manualFixture()
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const first = await reviewedPreparation(
        fixture,
        batchId,
        capture.batch.revision,
        capture.a.id,
      )
      assert.deepEqual(first.selected_lot_ids, [capture.a.id])
      assert.deepEqual(first.remaining_lot_ids, [capture.b.id])
      assert.deepEqual(
        first.effects.map((value) => [
          value.lot_id,
          value.part_id,
          value.location_id,
          value.quantity,
        ]),
        [[capture.a.id, '29', '43', '17']],
      )
      const source = (
        await fixture.db.pool.query(
          'SELECT original_key FROM executor_source WHERE target_id=$1 AND source_id=$2',
          [fixture.identity.target, capture.batch.source_id],
        )
      ).rows[0]
      assert.strictEqual(source.original_key, capture.batch.source_id)
      const key = randomUUID()
      const accepted = await fixture.http(
        `/preparations/${first.id}/approvals`,
        approval(first),
        key,
      )
      assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
      assert.deepEqual(
        (await fixture.http(`/preparations/${first.id}/approvals`, approval(first), key)).value,
        accepted.value,
      )
      assert.deepEqual(
        (await fixture.http(`/preparations/${first.id}/approvals`, approval(first))).value,
        accepted.value,
      )
      assert.strictEqual(
        (
          await fixture.http(
            `/preparations/${first.id}/approvals`,
            { ...approval(first), expected_plan_sha256: 'f'.repeat(64) },
            key,
          )
        ).status,
        409,
      )
      assert.strictEqual(
        (await fixture.fake.records()).filter((value) => value.method === 'POST').length,
        0,
      )
      const preparedReads = (
        await fixture.db.pool.query(
          'SELECT i.model,i.pk,r.outcome FROM manual_read_intent i JOIN manual_read_result r ON r.intent_id=i.id ORDER BY i.model',
        )
      ).rows
      assert.deepEqual(preparedReads, [
        { model: 'location', pk: '43', outcome: 'found' },
        { model: 'part', pk: '29', outcome: 'found' },
      ])
      const result = await applyRequested(fixture, accepted.value.run_id)
      assert.strictEqual(result.state, 'settled_complete')
      assert.deepEqual(result.confirmedStockIds, ['7101'])
      let posts = (await fixture.fake.records()).filter((value) => value.method === 'POST')
      assert.strictEqual(posts.length, 1)
      assert.strictEqual(posts[0].path, '/api/stock/')
      assert.strictEqual(
        posts[0].body.toString(),
        `{"barcode":"bi1:${capture.batch.source_id}:${capture.a.contribution_key}","location":"43","part":"29","quantity":"17"}`,
      )
      const completed = (await fixture.http(`/runs/${accepted.value.run_id}`)).value as ManualRunDto
      assert.strictEqual(completed.state, 'settled_complete')
      const approvedAt = (
        await fixture.db.pool.query(
          'SELECT a.created_at FROM manual_approval a JOIN manual_run r ON r.approval_id=a.id WHERE r.id=$1',
          [accepted.value.run_id],
        )
      ).rows[0].created_at as Date
      assert.strictEqual(completed.approved_at, approvedAt.toISOString())
      assert.deepEqual(completed.confirmed_stock_ids, ['7101'])
      assert.strictEqual(completed.operations[0].lot_id, capture.a.id)
      // The run carries its own plan facts, since the workspace lists only unapproved preparations.
      assert.strictEqual(completed.capability, first.capability)
      assert.strictEqual(completed.operations[0].part_label, first.effects[0].part_label)
      assert.strictEqual(completed.operations[0].location_label, first.effects[0].location_label)
      const head = (
        await fixture.db.pool.query('SELECT head FROM ui_stream WHERE id=$1', [
          completed.cursor.stream_id,
        ])
      ).rows[0].head
      assert.strictEqual(completed.cursor.sequence, head)
      await fixture.stop()
      await fixture.restartFake()
      await fixture.start()
      assert.deepEqual((await fixture.http(`/runs/${accepted.value.run_id}`)).value, completed)
      await capture.edit({ kind: 'lot', id: capture.a.id, label: 'A later draft label' })
      assert.deepEqual(
        (await fixture.http(`/preparations/${first.id}/approvals`, approval(first))).value,
        accepted.value,
      )
      const second = await reviewedPreparation(
        fixture,
        batchId,
        capture.batch.revision,
        capture.b.id,
      )
      const acceptedB = await fixture.http(`/preparations/${second.id}/approvals`, approval(second))
      assert.strictEqual(acceptedB.status, 200, JSON.stringify(acceptedB.value))
      await applyRequested(fixture, acceptedB.value.run_id)
      posts = (await fixture.fake.records()).filter((value) => value.method === 'POST')
      assert.strictEqual(posts.length, 2)
      assert.strictEqual(
        posts[1].body.toString(),
        `{"barcode":"bi1:${capture.batch.source_id}:${capture.b.contribution_key}","location":"48","part":"29","quantity":"23"}`,
      )
      await fixture.db.pool.query('DELETE FROM fake_stock WHERE pk=7101')
      const selectedAgain = await fixture.http(`/batches/${batchId}/preparations`, {
        expected_batch_revision: capture.batch.revision,
        selected_lot_ids: [capture.a.id],
      })
      assert.strictEqual(selectedAgain.value.status, 'blocked')
      assert.strictEqual(
        selectedAgain.value.issues.some(
          (value: { code: string }) => value.code === 'original_contribution_already_approved',
        ),
        true,
      )
      assert.deepEqual(
        (await fixture.http(`/preparations/${first.id}/approvals`, approval(first))).value,
        accepted.value,
      )
      assert.strictEqual(
        (await fixture.fake.records()).filter((value) => value.method === 'POST').length,
        2,
      )
      assert.deepEqual(
        (await fixture.fake.stocks()).map((value) => value.pk),
        ['7102'],
      )
      assert.strictEqual(
        (await fixture.db.pool.query('SELECT count(*)::int AS n FROM manual_approval')).rows[0].n,
        2,
      )
      assert.strictEqual(
        (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_run')).rows[0].n,
        2,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('unknown A blocks B and every create-recovery request; cancellation recovers untouched work only under the original run', async () => {
    const unknown = await manualFixture()
    try {
      const capture = await unknown.seedCapture()
      const preview = await reviewedPreparation(
        unknown,
        capture.batch.id,
        capture.batch.revision,
        capture.a.id,
      )
      const accepted = await unknown.http(
        `/preparations/${preview.id}/approvals`,
        approval(preview),
      )
      await unknown.fake.fault('drop_response')
      assert.strictEqual(
        (await applyRequested(unknown, accepted.value.run_id)).state,
        'recovery_required',
      )
      const state = (await unknown.http(`/runs/${accepted.value.run_id}`)).value as ManualRunDto
      assert.strictEqual(state.state, 'recovery_required')
      assert.strictEqual(state.operations[0].recovery_allowed, false)
      const recovery = await unknown.http(`/runs/${state.run_id}/recover`, {
        expected_run_revision: state.revision,
        operation_keys: [capture.a.id],
      })
      assert.strictEqual(recovery.status, 409)
      const blocked = await unknown.http(`/batches/${capture.batch.id}/preparations`, {
        expected_batch_revision: capture.batch.revision,
        selected_lot_ids: [capture.b.id],
      })
      assert.strictEqual(blocked.value.status, 'blocked')
      assert.strictEqual(
        blocked.value.issues.some(
          (value: { code: string }) => value.code === 'source_history_unsettled',
        ),
        true,
      )
      assert.strictEqual(
        (await unknown.fake.records()).filter((value) => value.method === 'POST').length,
        1,
      )
    } finally {
      await unknown.dispose()
    }
    const pending = await manualFixture()
    try {
      const capture = await pending.seedCapture()
      const preview = await reviewedPreparation(
        pending,
        capture.batch.id,
        capture.batch.revision,
        capture.a.id,
      )
      const accepted = await pending.http(
        `/preparations/${preview.id}/approvals`,
        approval(preview),
      )
      let state = (await pending.http(`/runs/${accepted.value.run_id}`)).value as ManualRunDto
      const cancelled = await pending.http(`/runs/${state.run_id}/cancel`, {
        expected_run_revision: state.revision,
      })
      assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
      state = (await pending.http(`/runs/${state.run_id}`)).value as ManualRunDto
      assert.strictEqual(state.state, 'settled_incomplete')
      assert.strictEqual(state.operations[0].recovery_allowed, true)
      const resumed = await pending.http(`/runs/${state.run_id}/recover`, {
        expected_run_revision: state.revision,
        operation_keys: [capture.a.id],
      })
      assert.strictEqual(resumed.status, 200, JSON.stringify(resumed.value))
      assert.strictEqual(resumed.value.run_id, accepted.value.run_id)
      const command = (
        await pending.db.pool.query(
          'SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1',
          [state.run_id],
        )
      ).rows[0]
      const result = await executeManualDispatch(
        pending.runner.pool,
        pending.runnerConfig,
        command.workflow_id,
        JSON.parse(command.payload_bytes.toString()),
      )
      assert.strictEqual(result.state, 'settled_complete')
      assert.strictEqual(
        (await pending.fake.records()).filter((value) => value.method === 'POST').length,
        1,
      )
      assert.strictEqual(
        (await pending.db.pool.query('SELECT count(*)::int AS n FROM manual_approval')).rows[0].n,
        1,
      )
      assert.strictEqual(
        (await pending.db.pool.query('SELECT count(*)::int AS n FROM executor_run')).rows[0].n,
        1,
      )
    } finally {
      await pending.dispose()
    }
  })
})
