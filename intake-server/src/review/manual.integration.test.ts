import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import type { ErrorRecord } from '#/events/error-record.ts'
import { captureLogs } from '#test/support/logs.ts'
import { randomUUID } from 'node:crypto'
import type { ManualPreviewDto, ManualRunDto } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import { manualFixture } from '#test/support/manual.ts'
import { executeManualDispatch } from './runner/runner.service.ts'
import { approval, observe } from '#test/support/batch-routes.ts'
import { applyInProcess } from '#test/support/in-process-apply.ts'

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

  test('replaying a preparation command refuses another command’s valid prepared response', async () => {
    const fixture = await manualFixture()
    try {
      const { batch, a, b } = await fixture.seedCapture()
      const firstScope = { expected_batch_revision: batch.revision, selected_lot_ids: [a.id] }
      const path = `/batches/${batch.id}/preparations`
      const key = randomUUID()
      await fixture.http(`/batches/${batch.id}/reviews`, firstScope)
      const first = await fixture.http(path, firstScope, key)
      assert.strictEqual(first.value.status, 'prepared')
      const second = await reviewedPreparation(fixture, batch.id, batch.revision, b.id)
      const client = await fixture.db.pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SET LOCAL session_replication_role = replica')
        await client.query(
          `UPDATE manual_prepare_outcome target
        SET response_bytes=source.response_bytes,response_digest=source.response_digest
        FROM manual_prepare_outcome source
        WHERE target.command_id=(SELECT prepare_command_id FROM manual_preparation WHERE id=$1)
          AND source.command_id=(SELECT prepare_command_id FROM manual_preparation WHERE id=$2)`,
          [first.value.preparation.id, second.id],
        )
        await client.query('COMMIT')
      } finally {
        client.release()
      }
      const replay = await fixture.http(path, firstScope, key)
      // The first send was saved, so its replay can't be called a refusal.
      assert.strictEqual(replay.status, 500, JSON.stringify(replay.value))
      assert.strictEqual(replay.value.code, 'internal_error')
    } finally {
      await fixture.dispose()
    }
  })

  test('damaged stored data refuses only an attempt that saved nothing, and is always logged', async (t) => {
    const fixture = await manualFixture()
    try {
      const { batch, a } = await fixture.seedCapture()
      const preview = await reviewedPreparation(fixture, batch.id, batch.revision, a.id)
      const approvals = `/preparations/${preview.id}/approvals`
      const key = randomUUID()
      const approved = await fixture.http(approvals, approval(preview), key)
      assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
      const runPath = `/runs/${approved.value.run_id}`
      const { revision } = (await fixture.http(runPath)).value as ManualRunDto

      const damage = (statement: string) =>
        transaction(fixture.db.pool, async (client) => {
          await client.query('SET LOCAL session_replication_role = replica')
          const { rowCount } = await client.query(statement)
          assert.isAbove(rowCount!, 0, statement)
        })
      await damage('DELETE FROM manual_preparation_lot')
      const logs = captureLogs(t)
      const answers = {
        read: await fixture.http(runPath),
        start: await fixture.http(`${runPath}/start`, { expected_run_revision: revision }),
        anotherClick: await fixture.http(approvals, approval(preview)),
        sameKey: await fixture.http(approvals, approval(preview), key),
      }
      await damage("UPDATE idempotency_record SET semantic_bytes='{}'")
      const damagedReceipt = await fixture.http(approvals, approval(preview), key)

      const given = Object.entries({ ...answers, damagedReceipt }).map(
        ([name, { status, value }]) => [name, status, value.code],
      )
      assert.deepEqual(given, [
        ['read', 500, 'internal_error'],
        ['start', 409, 'stored_data_damaged'],
        ['anotherClick', 409, 'stored_data_damaged'],
        ['sameKey', 200, undefined],
        ['damagedReceipt', 500, 'internal_error'],
      ])
      const failed = logs.records.filter((record) => record.event === 'request_failed')
      assert.deepEqual(
        failed.map((record) => record.request_id),
        [answers.read, answers.start, answers.anotherClick, damagedReceipt].map(
          ({ value }) => value.correlation_id,
        ),
      )
      const kept = await fixture.db.pool.query(
        `SELECT (SELECT count(*)::int FROM executor_approval) AS approvals,
          (SELECT count(*)::int FROM manual_dispatch) AS dispatches`,
      )
      assert.deepEqual(kept.rows[0], { approvals: 1, dispatches: 0 })
    } finally {
      await fixture.dispose()
    }
  })

  test('a Part with no category in InvenTree can be chosen, and takes the lot’s stock', async () => {
    const fixture = await manualFixture()
    try {
      // InvenTree answers `category: null` for it (`part_read_without_category.json`).
      await fixture.fake.seedMatch({ parts: [{ pk: 31, name: 'Loose part', category: null }] })
      const capture = await fixture.seedCapture()
      const value = await observe(fixture, capture.batch.id, 'part', '31')
      await capture.edit({ kind: 'part', id: capture.partId, choice: { mode: 'set', value } })

      const { batch, a } = capture
      const preview = await reviewedPreparation(fixture, batch.id, batch.revision, a.id)
      assert.deepInclude(preview.effects[0], { part_id: '31', part_label: 'Loose part' })
      const approved = await fixture.http(
        `/preparations/${preview.id}/approvals`,
        approval(preview),
      )
      assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
      const { state } = await applyInProcess(fixture, approved.value.run_id)

      assert.strictEqual(state, 'settled_complete')
      assert.deepEqual(
        (await fixture.fake.items()).map(({ part, quantity }) => [part, Number(quantity)]),
        [['31', 17]],
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('a run approved for another deployment is refused by name, and not as a server error', async (t) => {
    const fixture = await manualFixture()
    try {
      const { batch, a } = await fixture.seedCapture()
      const preview = await reviewedPreparation(fixture, batch.id, batch.revision, a.id)
      const approved = await fixture.http(
        `/preparations/${preview.id}/approvals`,
        approval(preview),
      )
      assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
      // Its own guards refuse this change, so the refusal can only be reached past them.
      await transaction(fixture.db.pool, async (client) => {
        await client.query('SET LOCAL session_replication_role = replica')
        await client.query("UPDATE executor_deployment SET continuity='another'")
      })

      const logs = captureLogs(t)
      const read = await fixture.http(`/runs/${approved.value.run_id}`)
      assert.deepEqual(
        [read.status, read.value.code, read.value.recovery],
        [409, 'deployment_binding_mismatch', 'review'],
      )
      assert.notExists(logs.records.find((record) => record.event === 'request_failed'))
    } finally {
      await fixture.dispose()
    }
  })

  test('selected fingerprints exclude B-only changes but reject shared edits, malformed/foreign scope and incomplete target reads', async () => {
    const fixture = await manualFixture()
    try {
      const capture = await fixture.seedCapture()
      const first = await reviewedPreparation(
        fixture,
        capture.batch.id,
        capture.batch.revision,
        capture.a.id,
      )
      await capture.edit({ kind: 'lot', id: capture.b.id, quantity: { mode: 'set', value: '24' } })
      let workspace = await fixture.http(`/batches/${capture.batch.id}/manual`)
      assert.strictEqual(workspace.status, 200, JSON.stringify(workspace.value))
      assert.strictEqual(
        workspace.value.lots.find((value: { lot_id: string }) => value.lot_id === capture.a.id)
          .reviewed,
        true,
      )
      assert.strictEqual(
        workspace.value.preparations.some((value: { id: string }) => value.id === first.id),
        true,
      )
      await capture.edit({
        kind: 'part',
        id: capture.partId,
        label: 'Changed shared Part description',
      })
      assert.strictEqual(
        (await fixture.http(`/preparations/${first.id}/approvals`, approval(first))).value.code,
        'stale_preparation',
      )
      workspace = await fixture.http(`/batches/${capture.batch.id}/manual`)
      assert.strictEqual(
        workspace.value.lots.every((value: { reviewed: boolean }) => !value.reviewed),
        true,
      )
      assert.strictEqual(
        (
          await fixture.http(`/batches/${capture.batch.id}/reviews`, {
            expected_batch_revision: capture.batch.revision,
            selected_lot_ids: Array.from({ length: 11 }, () => randomUUID()),
          })
        ).status,
        400,
      )
      assert.strictEqual(
        (
          await fixture.http(`/batches/${capture.batch.id}/reviews`, {
            expected_batch_revision: capture.batch.revision,
            selected_lot_ids: [randomUUID()],
          })
        ).status,
        409,
      )
      const second = await reviewedPreparation(
        fixture,
        capture.batch.id,
        capture.batch.revision,
        capture.a.id,
      )
      assert.strictEqual(
        (
          await fixture.http(`/preparations/${second.id}/approvals`, {
            ...approval(second),
            selected_lot_ids: [capture.b.id],
          })
        ).status,
        409,
      )
      const pending = await fixture.http(`/preparations/${second.id}/approvals`, approval(second))
      assert.strictEqual(pending.status, 200)
      const blocked = await fixture.http(`/batches/${capture.batch.id}/preparations`, {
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
        (await fixture.fake.records()).filter((value) => value.method === 'POST').length,
        0,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('manual source-owner bridge resists temporary shadows and restricted enrollment; exact batch/stream/actor parents and retained bytes reject corruption', async () => {
    const fixture = await manualFixture()
    try {
      const capture = await fixture.seedCapture()
      for (const connection of [fixture.api, fixture.runner, fixture.apply]) {
        await expect(
          connection.pool.query('INSERT INTO public.executor_source VALUES($1,$2,$3)', [
            fixture.identity.target,
            randomUUID(),
            randomUUID(),
          ]),
        ).rejects.toMatchObject({ code: '42501' })
        const privilege = await fixture.db.pool.query(
          "SELECT has_function_privilege($1,'public.manual_enroll_native_source()','EXECUTE') AS allowed",
          [connection.name],
        )
        assert.strictEqual(privilege.rows[0].allowed, false)
        await expect(
          connection.pool.query(
            'ALTER FUNCTION public.manual_enroll_native_source() SET search_path=pg_temp,public',
          ),
        ).rejects.toMatchObject({ code: '42501' })
      }
      const client = await fixture.api.pool.connect()
      try {
        await client.query('BEGIN')
        await client.query(
          'CREATE TEMP TABLE capture_source(id uuid,namespace_key text,created_by uuid); CREATE TEMP TABLE executor_source(target_id uuid,source_id uuid,original_key uuid)',
        )
        const sourceId = randomUUID()
        const streamId = randomUUID()
        const batchId = randomUUID()
        await client.query(
          'INSERT INTO public.capture_source(id,namespace_key,created_by) VALUES($1,$2,$3)',
          [sourceId, `native_batch:${sourceId}`, fixture.identity.actor],
        )
        await client.query('INSERT INTO public.ui_stream(id,stream_key) VALUES($1,$2)', [
          streamId,
          `manual-shadow:${batchId}`,
        ])
        await client.query(
          'INSERT INTO public.capture_batch(id,source_id,actor_id,target_id,target_context_id,stream_id,title) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [
            batchId,
            sourceId,
            fixture.identity.actor,
            fixture.identity.target,
            fixture.identity.context,
            streamId,
            'Legitimate native source',
          ],
        )
        assert.strictEqual(
          (await client.query('SELECT count(*)::int AS n FROM pg_temp.executor_source')).rows[0].n,
          0,
        )
        assert.strictEqual(
          (
            await client.query(
              'SELECT original_key FROM public.executor_source WHERE source_id=$1',
              [sourceId],
            )
          ).rows[0].original_key,
          sourceId,
        )
        await client.query('ROLLBACK')
      } finally {
        await client.query('ROLLBACK').catch(() => undefined)
        client.release()
      }
      const prepared = await reviewedPreparation(
        fixture,
        capture.batch.id,
        capture.batch.revision,
        capture.a.id,
      )
      const accepted = await fixture.http(
        `/preparations/${prepared.id}/approvals`,
        approval(prepared),
      )
      assert.strictEqual(accepted.status, 200)
      const other = await fixture.http('/batches', { title: 'Other batch stream', note: '' })
      assert.strictEqual(other.status, 201)
      const admin = await fixture.db.pool.connect()
      try {
        await admin.query('BEGIN')
        await admin.query('ALTER TABLE public.manual_run DISABLE TRIGGER manual_run_identity')
        await expect(
          admin.query('UPDATE public.manual_run SET stream_id=$2 WHERE id=$1', [
            accepted.value.run_id,
            other.value.cursor.stream_id,
          ]),
        ).rejects.toMatchObject({ code: '23503' })
        await admin.query('ROLLBACK')
      } finally {
        await admin.query('ROLLBACK').catch(() => undefined)
        admin.release()
      }
      assert.strictEqual(
        (
          await fixture.db.pool.query('SELECT stream_id FROM manual_run WHERE id=$1', [
            accepted.value.run_id,
          ])
        ).rows[0].stream_id,
        capture.batch.cursor.stream_id,
      )
      await expect(
        fixture.api.pool.query('UPDATE manual_preparation SET plan_bytes=$2 WHERE id=$1', [
          prepared.id,
          Buffer.from('{}'),
        ]),
      ).rejects.toMatchObject({ code: '42501' })
      await expect(
        fixture.db.pool.query('UPDATE manual_preparation SET plan_bytes=$2 WHERE id=$1', [
          prepared.id,
          Buffer.from('{}'),
        ]),
      ).rejects.toMatchObject({ code: '23000' })
      await expect(
        fixture.apply.pool.query(
          'INSERT INTO manual_approval(id,batch_id,preparation_id,actor_id) VALUES($1,$2,$3,$4)',
          [randomUUID(), capture.batch.id, prepared.id, fixture.identity.actor],
        ),
      ).rejects.toMatchObject({ code: '42501' })
      assert.strictEqual(
        (await fixture.fake.records()).filter((value) => value.method === 'POST').length,
        0,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('unavailable preparation reads retain intents/results without a plan; changed facts during reads block publication', async (t) => {
    const log = captureLogs(t)
    // Only `/4`'s fake can hold a read open.
    const fixture = await manualFixture({ fourth: true })
    try {
      const capture = await fixture.seedCapture()
      const scope = {
        expected_batch_revision: capture.batch.revision,
        selected_lot_ids: [capture.a.id],
      }
      assert.strictEqual(
        (await fixture.http(`/batches/${capture.batch.id}/reviews`, scope)).status,
        200,
      )
      await fixture.fake.fault('read_unavailable')
      const blocked = await fixture.http(`/batches/${capture.batch.id}/preparations`, scope)
      assert.strictEqual(blocked.value.status, 'blocked')
      assert.strictEqual(
        blocked.value.issues.every(
          (value: { code: string }) => value.code === 'inventory_read_unavailable',
        ),
        true,
      )
      // Review's record keeps the failed read's own error as the refusal's cause.
      const [reviewRecord] = log.records.filter(
        (record) => record.event === 'prepare_target_read_failed',
      )
      const refusal = reviewRecord!.error as ErrorRecord
      assert.strictEqual(refusal.code, 'inventory_read_unavailable')
      assert.ok(refusal.cause, JSON.stringify(refusal))
      assert.strictEqual(
        (await fixture.db.pool.query('SELECT count(*)::int AS n FROM manual_preparation')).rows[0]
          .n,
        0,
      )
      assert.strictEqual(
        (
          await fixture.db.pool.query(
            "SELECT count(*)::int AS n FROM manual_read_result WHERE outcome='unavailable'",
          )
        ).rows[0].n,
        2,
      )
      await fixture.fake.fault('hold_reads')
      const count = (await fixture.fake.records()).length
      const pending = fixture.http(`/batches/${capture.batch.id}/preparations`, scope)
      for (let attempt = 0; attempt < 100; attempt++) {
        if ((await fixture.fake.records()).length >= count + 2) {
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      assert.strictEqual((await fixture.fake.records()).length, count + 2)
      await capture.edit({
        kind: 'part',
        id: capture.partId,
        label: 'Changed while target was reading',
      })
      await fixture.fake.fault('none')
      const changed = await pending
      assert.strictEqual(changed.value.status, 'blocked')
      assert.strictEqual(
        changed.value.issues.some((value: { code: string }) => value.code === 'stale_preparation'),
        true,
      )
      assert.strictEqual(
        (await fixture.db.pool.query('SELECT count(*)::int AS n FROM manual_preparation')).rows[0]
          .n,
        0,
      )
      assert.strictEqual(
        (await fixture.fake.records()).filter((value) => value.method === 'POST').length,
        0,
      )
    } finally {
      await fixture.fake.fault('none')
      await fixture.dispose()
    }
  })

  test('missing retained preparation indexes or successful read receipts cannot authorize approval', async () => {
    for (const damaged of [
      'manual_preparation_lot',
      'manual_preparation_review',
      'manual_read_result',
    ]) {
      const fixture = await manualFixture()
      try {
        const capture = await fixture.seedCapture()
        const prepared = await reviewedPreparation(
          fixture,
          capture.batch.id,
          capture.batch.revision,
          capture.a.id,
        )
        // Privileged fault injection is confined to this random disposable database.
        // Runtime roles cannot delete these rows or disable their immutable triggers.
        await fixture.db.pool.query(`ALTER TABLE ${damaged} DISABLE TRIGGER USER`)
        if (damaged === 'manual_preparation_review') {
          await fixture.db.pool.query('DELETE FROM manual_preparation_review WHERE subject_id=$1', [
            capture.partId,
          ])
        } else {
          await fixture.db.pool.query(`DELETE FROM ${damaged}`)
        }
        await fixture.db.pool.query(`ALTER TABLE ${damaged} ENABLE TRIGGER USER`)
        const rejected = await fixture.http(
          `/preparations/${prepared.id}/approvals`,
          approval(prepared),
        )
        assert.strictEqual(rejected.status, 409, damaged)
        assert.strictEqual(rejected.value.code, 'stored_data_damaged', damaged)
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_approval')).rows[0]
            .n,
          0,
        )
        assert.strictEqual(
          (await fixture.fake.records()).filter((value) => value.method === 'POST').length,
          0,
        )
      } finally {
        await fixture.dispose()
      }
    }
  })

  test('scheduler recovery of an already claimed manual dispatch never relaunches its physical writer', async () => {
    const fixture = await manualFixture()
    try {
      const capture = await fixture.seedCapture()
      const prepared = await reviewedPreparation(
        fixture,
        capture.batch.id,
        capture.batch.revision,
        capture.a.id,
      )
      const accepted = await fixture.http(
        `/preparations/${prepared.id}/approvals`,
        approval(prepared),
      )
      const run = (await fixture.http(`/runs/${accepted.value.run_id}`)).value as ManualRunDto
      assert.strictEqual(
        (await fixture.http(`/runs/${run.run_id}/start`, { expected_run_revision: run.revision }))
          .status,
        200,
      )
      await fixture.runner.pool.query(
        "UPDATE manual_dispatch SET state='running' WHERE run_id=$1",
        [run.run_id],
      )
      const retained = (
        await fixture.db.pool.query(
          'SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1',
          [run.run_id],
        )
      ).rows[0]
      await executeManualDispatch(
        fixture.runner.pool,
        fixture.runnerConfig,
        retained.workflow_id,
        JSON.parse(retained.payload_bytes.toString()),
      )
      const inspected = (await fixture.http(`/runs/${run.run_id}`)).value as ManualRunDto
      assert.strictEqual(inspected.state, 'recovery_required')
      assert.strictEqual(inspected.dispatch_state, 'interrupted')
      assert.isNull(inspected.supported_effects![0].recovery_action)
      assert.strictEqual(
        (await fixture.fake.records()).filter((value) => value.method === 'POST').length,
        0,
      )
      assert.deepEqual(await fixture.fake.stocks(), [])
    } finally {
      await fixture.dispose()
    }
  })

  test('the sealed preparation outcome rejects changed display labels, excluded scope and missing/corrupt outcome before display or approval', async () => {
    for (const damage of [
      'lot_label',
      'remaining_lot_ids',
      'missing_outcome',
      'outcome_digest',
      'noncanonical_outcome',
    ]) {
      const fixture = await manualFixture()
      try {
        const capture = await fixture.seedCapture()
        const prepared = await reviewedPreparation(
          fixture,
          capture.batch.id,
          capture.batch.revision,
          capture.a.id,
        )
        if (damage === 'lot_label' || damage === 'remaining_lot_ids') {
          const corrupted = structuredClone(prepared)
          if (damage === 'lot_label') {
            corrupted.effects[0].lot_label = 'Packet B'
          } else {
            corrupted.remaining_lot_ids = []
          }
          await fixture.db.pool.query('ALTER TABLE manual_preparation DISABLE TRIGGER USER')
          await fixture.db.pool.query(
            'UPDATE manual_preparation SET preview_bytes=$2 WHERE id=$1',
            [prepared.id, Buffer.from(canonical(corrupted))],
          )
          await fixture.db.pool.query('ALTER TABLE manual_preparation ENABLE TRIGGER USER')
        } else {
          await fixture.db.pool.query('ALTER TABLE manual_prepare_outcome DISABLE TRIGGER USER')
          if (damage === 'missing_outcome') {
            await fixture.db.pool.query('DELETE FROM manual_prepare_outcome')
          } else if (damage === 'outcome_digest') {
            await fixture.db.pool.query('UPDATE manual_prepare_outcome SET response_digest=$1', [
              Buffer.alloc(32),
            ])
          } else {
            const bytes = Buffer.from(
              JSON.stringify({ status: 'prepared', preparation: prepared }, null, 2),
            )
            await fixture.db.pool.query(
              'UPDATE manual_prepare_outcome SET response_bytes=$1,response_digest=sha256($1)',
              [bytes],
            )
          }
          await fixture.db.pool.query('ALTER TABLE manual_prepare_outcome ENABLE TRIGGER USER')
        }
        const workspace = await fixture.http(`/batches/${capture.batch.id}/manual`)
        assert.strictEqual(workspace.status, 500, damage)
        assert.strictEqual(
          (await fixture.http(`/preparations/${prepared.id}/approvals`, approval(prepared))).status,
          409,
          damage,
        )
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_approval')).rows[0]
            .n,
          0,
          damage,
        )
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_run')).rows[0].n,
          0,
          damage,
        )
        assert.strictEqual(
          (await fixture.fake.records()).filter((value) => value.method === 'POST').length,
          0,
          damage,
        )
      } finally {
        await fixture.dispose()
      }
    }
  })
})
