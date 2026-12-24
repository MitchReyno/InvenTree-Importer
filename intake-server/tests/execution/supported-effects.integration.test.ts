import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import type {
  CaptureSnapshotDto,
  ManualPreviewDto,
  ManualRunDto,
  CaptureObservationDto,
} from '@invimport/contracts'
import { createHash, randomUUID } from 'node:crypto'
import { transaction } from '#/db/database.ts'
import { manualFixture } from '#test/support/manual.ts'
import { inProcessDispatchApply } from '#test/support/in-process-apply.ts'
import { loadRun } from '#/execution/authority.service.ts'
import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import { sentCreateBody } from '#/execution/effects/effects-sent-body.service.ts'
import { supportedStates } from '#/execution/effects/effects-state.service.ts'
import { effectStepKey } from '#/execution/effects/effects-step.ts'
import { priorPartTransfer } from '#/execution/attachments/part-attachment-index.service.ts'
import {
  attemptManualDispatch,
  executeManualDispatch,
  settleRevokedDispatches,
} from '#/review/runner/runner.service.ts'
import { requestCancel, writer } from '#test/support/manual-dispatch.ts'
import { mediaService } from '#/media/media.service.ts'
import { editMedia } from '#/media/edit.service.ts'

useSystemClock()

describe('supported-effects', () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWP4ICLHdUIDAAhZAh0cg3OhAAAAAElFTkSuQmCC',
    'base64',
  )

  type Fixture = Awaited<ReturnType<typeof manualFixture>>
  async function dispatch(fixture: Fixture, runId: string) {
    const result = await fixture.db.pool.query(
      `SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1`,
      [runId],
    )
    const row = result.rows[0]
    return executeManualDispatch(
      fixture.runner.pool,
      fixture.runnerConfig,
      row.workflow_id,
      JSON.parse(row.payload_bytes.toString('utf8')),
      undefined,
      inProcessDispatchApply(fixture),
    )
  }
  async function attemptNewest(fixture: Fixture, runId: string, checkWriter: () => Promise<void>) {
    const result = await fixture.db.pool.query(
      `SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1 ORDER BY d.sequence DESC LIMIT 1`,
      [runId],
    )
    const row = result.rows[0]
    return attemptManualDispatch(
      fixture.runner.pool,
      fixture.runnerConfig,
      row.workflow_id,
      JSON.parse(row.payload_bytes.toString('utf8')),
      checkWriter,
    )
  }
  async function createChoice(fixture: Fixture, description?: string) {
    const captured = await fixture.seedCapture()
    let batch = captured.batch
    async function observe<M extends 'category' | 'parameter_template' | 'category_parameter'>(
      model: M,
      pk: string,
    ) {
      const response = await fixture.http(`/batches/${batch.id}/observations`, { model, pk })
      assert.strictEqual(response.status, 201, JSON.stringify(response.value))
      const observed = response.value as CaptureObservationDto
      return {
        observation_id: observed.id,
        target_context_id: observed.target_context_id,
        model,
        pk: observed.pk,
      }
    }
    const category = await observe('category', '81')
    const template = await observe('parameter_template', '201')
    const categoryMapping = await observe('category_parameter', '301')
    const changed = await fixture.http(`/batches/${batch.id}/edits`, {
      expected_revision: batch.revision,
      change: {
        kind: 'part',
        id: batch.parts[0].id,
        choice: {
          mode: 'create',
          spec: {
            name: 'Shared resistor Ω',
            ...(description ? { description } : {}),
            category,
            parameters: [{ template, category_mapping: categoryMapping, value: '4.7 kΩ' }],
            manufacturer: null,
            supplier: null,
            tags: ['SMD', 'Bench intake new tag'],
          },
        },
      },
    })
    assert.strictEqual(changed.status, 200, JSON.stringify(changed.value))
    batch = changed.value as CaptureSnapshotDto
    return { ...captured, batch }
  }
  async function approve(fixture: Fixture, batch: CaptureSnapshotDto, lotId: string) {
    const scope = { expected_batch_revision: batch.revision, selected_lot_ids: [lotId] }
    const reviewed = await fixture.http(`/batches/${batch.id}/reviews`, scope)
    assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
    const prepared = await fixture.http(`/batches/${batch.id}/preparations`, scope)
    assert.strictEqual(prepared.status, 200, JSON.stringify(prepared.value))
    assert.strictEqual(prepared.value.status, 'prepared', JSON.stringify(prepared.value))
    const preview = prepared.value.preparation as ManualPreviewDto
    const approved = await fixture.http(`/preparations/${preview.id}/approvals`, {
      preparation_id: preview.id,
      expected_plan_sha256: preview.plan_sha256,
      expected_review_fingerprint: preview.review_fingerprint,
      selected_lot_ids: preview.selected_lot_ids,
      expected_target_revision: preview.target_revision,
    })
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
    return approved.value.run_id as string
  }
  async function run(fixture: Fixture, id: string): Promise<ManualRunDto> {
    const result = await fixture.http(`/runs/${id}`)
    assert.strictEqual(result.status, 200, JSON.stringify(result.value))
    return result.value
  }
  async function recover(fixture: Fixture, id: string, keys: string[]) {
    const current = await run(fixture, id)
    const result = await fixture.http(`/runs/${id}/recover`, {
      expected_run_revision: current.revision,
      effect_keys: keys,
    })
    assert.strictEqual(result.status, 200, JSON.stringify(result.value))
    await dispatch(fixture, id)
  }

  test('a Part description is sent with the create and confirmed from the target', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const capture = await createChoice(fixture, 'Through-hole, 1/4 W')
      const runId = await approve(fixture, capture.batch, capture.a.id)
      const queued = await fixture.http(`/runs/${runId}/start`, {
        expected_run_revision: (await run(fixture, runId)).revision,
      })
      assert.strictEqual(queued.status, 200, JSON.stringify(queued.value))
      await dispatch(fixture, runId)
      const current = await run(fixture, runId)
      assert.strictEqual(current.state, 'settled_complete')
      const partRequest = (await fixture.fake.records()).find(
        (record) => record.method === 'POST' && record.path === '/api/part/?tags=true',
      )!
      assert.strictEqual(
        JSON.parse(partRequest.body.toString('utf8')).description,
        'Through-hole, 1/4 W',
      )
      const create = current.supported_effects!.find((effect) => effect.kind === 'create_part')!
      assert.strictEqual(create.certainty, 'confirmed')
      assert.strictEqual(create.inputs.description, 'Through-hole, 1/4 W')
    } finally {
      await fixture.dispose()
    }
  })

  test('a value InvenTree refuses is reported as rejected, and only that one', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const capture = await createChoice(fixture)
      await fixture.fake.fault('reject_parameter')
      const runId = await approve(fixture, capture.batch, capture.a.id)
      const queued = await fixture.http(`/runs/${runId}/start`, {
        expected_run_revision: (await run(fixture, runId)).revision,
      })
      assert.strictEqual(queued.status, 200, JSON.stringify(queued.value))
      await dispatch(fixture, runId)
      const current = await run(fixture, runId)
      const byKind = (kind: string) =>
        current.supported_effects!.find((effect) => effect.kind === kind)!
      assert.strictEqual(byKind('parameter').rejected, true)
      assert.strictEqual(byKind('parameter').certainty, 'unknown')
      assert.deepEqual(byKind('parameter').remote_pks, [])
      assert.strictEqual(byKind('create_part').certainty, 'confirmed')
      assert.strictEqual('rejected' in byKind('create_part'), false)
    } finally {
      await fixture.dispose()
    }
  })

  test('a permission error is not a refused value', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const capture = await createChoice(fixture)
      await fixture.fake.fault('forbid_parameter')
      const runId = await approve(fixture, capture.batch, capture.a.id)
      const queued = await fixture.http(`/runs/${runId}/start`, {
        expected_run_revision: (await run(fixture, runId)).revision,
      })
      assert.strictEqual(queued.status, 200, JSON.stringify(queued.value))
      await dispatch(fixture, runId)
      const parameter = (await run(fixture, runId)).supported_effects!.find(
        (effect) => effect.kind === 'parameter',
      )!
      assert.strictEqual(parameter.certainty, 'unknown')
      assert.strictEqual('rejected' in parameter, false)
    } finally {
      await fixture.dispose()
    }
  })

  test('one new shared Part survives dependent failure, restart, selected repair and later lot without duplicate stock', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const capture = await createChoice(fixture)
      const a = await approve(fixture, capture.batch, capture.a.id)
      const queued = await fixture.http(`/runs/${a}/start`, {
        expected_run_revision: (await run(fixture, a)).revision,
      })
      assert.strictEqual(queued.status, 200, JSON.stringify(queued.value))
      await fixture.fake.fault('fail_parameter_after_part')
      await dispatch(fixture, a)
      let current = await run(fixture, a)
      assert.strictEqual(current.state, 'settled_incomplete')
      assert.deepEqual(
        current.part_outputs?.map((output) => ({ pks: output.remote_pks, usable: output.usable })),
        [{ pks: ['8101'], usable: true }],
      )
      assert.strictEqual(
        (await fixture.db.pool.query('SELECT count(*) FROM fake_part')).rows[0].count,
        '1',
      )
      const partRequest = (await fixture.fake.records()).find(
        (record) => record.method === 'POST' && record.path === '/api/part/?tags=true',
      )!
      assert.strictEqual(
        partRequest.body.toString('utf8'),
        '{"category":"81","copy_category_parameters":false,"name":"Shared resistor Ω","tags":["SMD","Bench intake new tag"]}',
      )
      await fixture.stop()
      await fixture.restartFake()
      await fixture.start()
      await fixture.fake.fault('none')
      const parameter = current.supported_effects!.find((effect) => effect.kind === 'parameter')!
      await recover(fixture, a, [parameter.operation_key])
      current = await run(fixture, a)
      const stock = current.supported_effects!.find((effect) => effect.kind === 'create_stock')!
      await recover(fixture, a, [stock.operation_key])
      assert.strictEqual((await run(fixture, a)).state, 'settled_complete')
      const b = await approve(fixture, capture.batch, capture.b.id)
      assert.strictEqual(
        (
          await fixture.http(`/runs/${b}/start`, {
            expected_run_revision: (await run(fixture, b)).revision,
          })
        ).status,
        200,
      )
      await dispatch(fixture, b)
      assert.strictEqual((await run(fixture, b)).state, 'settled_complete')
      assert.strictEqual(
        (await fixture.db.pool.query('SELECT count(*) FROM fake_part')).rows[0].count,
        '1',
      )
      const stocks = await fixture.fake.stocks()
      assert.deepEqual(
        stocks.map((stock) => ({ part: stock.part, quantity: stock.quantity })),
        [
          { part: '8101', quantity: '17' },
          { part: '8101', quantity: '23' },
        ],
      )
      assert.strictEqual(
        (await fixture.fake.records()).filter(
          (record) => record.method === 'POST' && record.path === '/api/part/?tags=true',
        ).length,
        1,
      )
      assert.strictEqual(
        (await fixture.fake.records()).filter(
          (record) => record.method === 'POST' && record.path === '/api/stock/',
        ).length,
        2,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('malformed attributable Part output needs explicit original-run assessment and never another create', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const capture = await createChoice(fixture)
      const id = await approve(fixture, capture.batch, capture.a.id)
      await fixture.http(`/runs/${id}/start`, {
        expected_run_revision: (await run(fixture, id)).revision,
      })
      await fixture.fake.fault('part_malformed')
      await dispatch(fixture, id)
      let current = await run(fixture, id)
      assert.strictEqual(current.state, 'recovery_required')
      assert.deepEqual(current.part_outputs?.[0].remote_pks, ['8101'])
      assert.strictEqual(current.part_outputs?.[0].usable, false)
      const create = current.supported_effects!.find((effect) => effect.kind === 'create_part')!
      assert.strictEqual(create.recovery_action, 'verify_effect')
      const selected = await fixture.http(`/runs/${id}/recover`, {
        expected_run_revision: current.revision,
        assessment_keys: [create.operation_key],
      })
      assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
      await fixture.fake.fault('none')
      await dispatch(fixture, id)
      current = await run(fixture, id)
      assert.strictEqual(current.part_outputs?.[0].usable, true)
      assert.strictEqual(
        current.supported_effects!.find((effect) => effect.kind === 'create_part')?.certainty,
        'confirmed',
      )
      assert.strictEqual(
        (await fixture.fake.records()).filter(
          (record) => record.method === 'POST' && record.path === '/api/part/?tags=true',
        ).length,
        1,
      )
      assert.strictEqual(
        (
          await fixture.db.pool.query(
            `SELECT certainty FROM executor_supported_effect e JOIN executor_supported_operation o USING(run_id,operation_key) WHERE o.kind='create_part'`,
          )
        ).rows[0].certainty,
        'unknown',
      )
      const changed = await fixture.http(`/runs/${id}/recover`, {
        expected_run_revision: current.revision,
        effect_keys: [create.operation_key],
      })
      assert.strictEqual(changed.status, 409)
    } finally {
      await fixture.dispose()
    }
  })

  test('a check waiting for the writer can be cancelled, and once settled it is offered again', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const capture = await createChoice(fixture)
      const id = await approve(fixture, capture.batch, capture.a.id)
      await fixture.http(`/runs/${id}/start`, {
        expected_run_revision: (await run(fixture, id)).revision,
      })
      await fixture.fake.fault('part_malformed')
      await dispatch(fixture, id)
      await fixture.fake.fault('none')
      const createAction = async () =>
        (await run(fixture, id)).supported_effects!.find((effect) => effect.kind === 'create_part')!
      const create = await createAction()
      assert.strictEqual(create.recovery_action, 'verify_effect')
      const choose = async () => {
        const chosen = await fixture.http(`/runs/${id}/recover`, {
          expected_run_revision: (await run(fixture, id)).revision,
          assessment_keys: [create.operation_key],
        })
        assert.strictEqual(chosen.status, 200, JSON.stringify(chosen.value))
      }
      await choose()
      const waited = await attemptNewest(fixture, id, writer('writer_identity_changed'))
      assert.strictEqual(waited.kind, 'waiting')
      let current = await run(fixture, id)
      assert.strictEqual(current.state, 'recovery_required')
      assert.strictEqual(current.dispatch_state, 'queued')
      assert.strictEqual(current.dispatch_waiting, 'writer_identity_changed')
      assert.strictEqual((await createAction()).recovery_action, null)
      await requestCancel(fixture, id)
      // Revoked, the check will never start: it is stopping, no longer waiting for the writer.
      current = await run(fixture, id)
      assert.strictEqual(current.state, 'stopping')
      assert.strictEqual(current.dispatch_state, 'queued')
      assert.strictEqual(current.dispatch_waiting, undefined)
      assert.strictEqual(
        await settleRevokedDispatches(fixture.runner.pool, fixture.runnerConfig),
        1,
      )
      current = await run(fixture, id)
      assert.strictEqual(current.state, 'recovery_required')
      assert.strictEqual(current.dispatch_state, 'finished')
      assert.strictEqual((await createAction()).recovery_action, 'verify_effect')
      // Chosen again after the cancellation, the check is not revoked by it and runs.
      await choose()
      current = await run(fixture, id)
      assert.strictEqual(current.state, 'recovery_required')
      assert.strictEqual(current.dispatch_state, 'queued')
      await dispatch(fixture, id)
      current = await run(fixture, id)
      assert.strictEqual(current.part_outputs?.[0].usable, true)
      assert.strictEqual(
        (await fixture.fake.records()).filter(
          (record) => record.method === 'POST' && record.path === '/api/part/?tags=true',
        ).length,
        1,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('unattributed or multiple Part creates retain all evidence and block recovery and later rounds', async () => {
    for (const fault of ['part_drop_response', 'part_multiple']) {
      const fixture = await manualFixture({ effects: true })
      try {
        const capture = await createChoice(fixture)
        const id = await approve(fixture, capture.batch, capture.a.id)
        await fixture.http(`/runs/${id}/start`, {
          expected_run_revision: (await run(fixture, id)).revision,
        })
        await fixture.fake.fault(fault)
        await dispatch(fixture, id)
        const current = await run(fixture, id)
        assert.strictEqual(current.state, 'recovery_required')
        assert.deepEqual(
          current.part_outputs?.[0].remote_pks,
          fault === 'part_multiple' ? ['8101', '7777'] : [],
        )
        assert.ok(current.supported_effects?.every((effect) => effect.recovery_action === null))
        const rejected = await fixture.http(`/runs/${id}/recover`, {
          expected_run_revision: current.revision,
          assessment_keys: [current.supported_effects![0].operation_key],
        })
        assert.strictEqual(rejected.status, 409)
        const later = await fixture.http(`/batches/${capture.batch.id}/preparations`, {
          expected_batch_revision: capture.batch.revision,
          selected_lot_ids: [capture.b.id],
        })
        assert.strictEqual(later.value.status, 'blocked')
        assert.ok(
          later.value.issues.some(
            (issue: { code: string }) => issue.code === 'source_history_unsettled',
          ),
        )
        assert.strictEqual(
          (await fixture.fake.records()).filter(
            (record) => record.method === 'POST' && record.path === '/api/part/?tags=true',
          ).length,
          1,
        )
        assert.strictEqual((await fixture.fake.stocks()).length, 0)
      } finally {
        await fixture.dispose()
      }
    }
  })

  test('incomplete mapped catalogue reads retain failed preparation receipts and publish no executable plan', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const capture = await createChoice(fixture)
      const scope = {
        expected_batch_revision: capture.batch.revision,
        selected_lot_ids: [capture.a.id],
      }
      assert.strictEqual(
        (await fixture.http(`/batches/${capture.batch.id}/reviews`, scope)).status,
        200,
      )
      await fixture.fake.fault('mapping_incomplete')
      const result = await fixture.http(`/batches/${capture.batch.id}/preparations`, scope)
      assert.strictEqual(result.value.status, 'blocked')
      assert.ok(
        result.value.issues.some(
          (issue: { code: string }) => issue.code === 'inventory_read_unavailable',
        ),
      )
      assert.strictEqual(
        (await fixture.db.pool.query('SELECT count(*) FROM manual_preparation')).rows[0].count,
        '0',
      )
      assert.strictEqual(
        (
          await fixture.db.pool.query(
            "SELECT count(*) FROM manual_read_result WHERE outcome='unavailable'",
          )
        ).rows[0].count,
        '1',
      )
      assert.strictEqual(
        (await fixture.fake.records()).filter((record) => record.method === 'POST').length,
        0,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('original selected repair reacquires source guard after a later round and refuses overlap', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const capture = await createChoice(fixture)
      const a = await approve(fixture, capture.batch, capture.a.id)
      await fixture.http(`/runs/${a}/start`, {
        expected_run_revision: (await run(fixture, a)).revision,
      })
      await fixture.fake.fault('fail_parameter_after_part')
      await dispatch(fixture, a)
      await fixture.fake.fault('none')
      const b = await approve(fixture, capture.batch, capture.b.id)
      const original = await run(fixture, a)
      const parameter = original.supported_effects!.find((effect) => effect.kind === 'parameter')!
      const overlap = await fixture.http(`/runs/${a}/recover`, {
        expected_run_revision: original.revision,
        effect_keys: [parameter.operation_key],
      })
      assert.strictEqual(overlap.status, 409)
      await fixture.http(`/runs/${b}/start`, {
        expected_run_revision: (await run(fixture, b)).revision,
      })
      await dispatch(fixture, b)
      await recover(fixture, a, [parameter.operation_key])
      const current = await run(fixture, a)
      assert.strictEqual(
        current.supported_effects!.find((effect) => effect.kind === 'parameter')!.certainty,
        'confirmed',
      )
      assert.strictEqual(
        (
          await fixture.db.pool.query('SELECT active_run FROM executor_guard WHERE target_id=$1', [
            fixture.identity.target,
          ])
        ).rows[0].active_run,
        null,
      )
      assert.strictEqual(
        (await fixture.db.pool.query('SELECT count(*) FROM executor_approval')).rows[0].count,
        '2',
      )
      assert.strictEqual(
        (await fixture.db.pool.query('SELECT count(*) FROM fake_part')).rows[0].count,
        '1',
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('consumed and deleted historical stock verification never authorizes replacement creates', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const capture = await createChoice(fixture)
      const id = await approve(fixture, capture.batch, capture.a.id)
      await fixture.http(`/runs/${id}/start`, {
        expected_run_revision: (await run(fixture, id)).revision,
      })
      await dispatch(fixture, id)
      for (const deleted of [false, true]) {
        if (deleted) {
          await fixture.db.pool.query('DELETE FROM fake_stock')
        } else {
          await fixture.db.pool.query("UPDATE fake_stock SET quantity='0'")
        }
        let current = await run(fixture, id)
        const operation = current.supported_effects!.find(
          (effect) => effect.kind === 'create_stock',
        )!
        assert.strictEqual(operation.recovery_action, 'verify_effect')
        const selected = await fixture.http(`/runs/${id}/recover`, {
          expected_run_revision: current.revision,
          assessment_keys: [operation.operation_key],
        })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        await dispatch(fixture, id)
        current = await run(fixture, id)
        const historical = current.supported_effects!.find(
          (effect) => effect.kind === 'create_stock',
        )!
        assert.strictEqual(historical.certainty, 'confirmed')
        assert.strictEqual(historical.verification, 'missing_or_changed')
        const replacement = await fixture.http(`/runs/${id}/recover`, {
          expected_run_revision: current.revision,
          effect_keys: [historical.operation_key],
        })
        assert.strictEqual(replacement.status, 409)
      }
      const repeated = await fixture.http(`/batches/${capture.batch.id}/preparations`, {
        expected_batch_revision: capture.batch.revision,
        selected_lot_ids: [capture.a.id],
      })
      assert.strictEqual(repeated.value.status, 'blocked')
      assert.ok(
        repeated.value.issues.some(
          (issue: { code: string }) => issue.code === 'original_contribution_already_approved',
        ),
      )
      assert.strictEqual(
        (await fixture.fake.records()).filter(
          (record) => record.method === 'POST' && record.path === '/api/stock/',
        ).length,
        1,
      )
    } finally {
      await fixture.dispose()
    }
  })

  async function selectPartAttachment(fixture: Fixture, batchId: string, partId: string) {
    assert.ok(fixture.store)
    const digest = createHash('sha256').update(png).digest()
    const ids = { evidence: randomUUID(), version: randomUUID(), decode: randomUUID() }
    await transaction(fixture.db.pool, async (client) => {
      await fixture.store!.publish(client, png)
      await client.query('INSERT INTO media_batch(batch_id) VALUES($1) ON CONFLICT DO NOTHING', [
        batchId,
      ])
      await client.query(
        'INSERT INTO media_blob(digest,byte_size) VALUES($1,$2) ON CONFLICT DO NOTHING',
        [digest, String(png.length)],
      )
      await client.query(
        'INSERT INTO media_evidence(id,batch_id,label,actor_id) VALUES($1,$2,$3,$4)',
        [ids.evidence, batchId, 'datasheet.png', fixture.identity.actor],
      )
      await client.query(
        `INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,actor_id)
         VALUES($1,$2,$3,'original',$4,'image/png',$5)`,
        [ids.version, batchId, ids.evidence, digest, fixture.identity.actor],
      )
      await client.query(
        "INSERT INTO media_decode_command(id,batch_id,version_id,build) VALUES($1,$2,$3,'supported-effects-fixture/1')",
        [ids.decode, batchId, ids.version],
      )
      await client.query(
        "INSERT INTO media_decode_result(command_id,state,decoder_build) VALUES($1,'ready','supported-effects-fixture/1')",
        [ids.decode],
      )
    })
    const repository = mediaService(fixture.api.pool, fixture.config, fixture.store)
    const snapshot = await repository.snapshot(batchId)
    const changed = await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: snapshot.revision,
      change: {
        kind: 'select_attachment',
        subject_id: partId,
        mode: 'selected',
        version_id: ids.version,
        destination: 'part_attachment',
      },
    })
    assert.strictEqual((changed as { revision: string }).revision !== snapshot.revision, true)
  }

  async function posts(fixture: Fixture, path: string) {
    return (await fixture.fake.records()).filter(
      (record) => record.method === 'POST' && record.path === path,
    ).length
  }

  async function startRun(fixture: Fixture, id: string) {
    const queued = await fixture.http(`/runs/${id}/start`, {
      expected_run_revision: (await run(fixture, id)).revision,
    })
    assert.strictEqual(queued.status, 200, JSON.stringify(queued.value))
  }

  function effect(current: ManualRunDto, kind: string) {
    return current.supported_effects!.find((value) => value.kind === kind)!
  }

  for (const stage of [false, true]) {
    test(`created Part attachment on ${stage ? '/3' : '/2'} with a later independent Capture subject`, async () => {
      const fixture = await manualFixture({ media: true, records: true, stage })
      try {
        const capture = await createChoice(fixture)
        await selectPartAttachment(fixture, capture.batch.id, capture.batch.parts[0].id)
        const a = await approve(fixture, capture.batch, capture.a.id)
        await startRun(fixture, a)
        await fixture.fake.fault('part_attachment_incomplete')
        await dispatch(fixture, a)
        let current = await run(fixture, a)
        assert.strictEqual(current.state, 'recovery_required')
        let attachment = effect(current, 'part_attachment')
        assert.deepEqual(
          [attachment.certainty, attachment.remote_pks, attachment.verification],
          ['unknown', ['13001'], 'missing_or_changed'],
        )
        assert.strictEqual(attachment.recovery_action, 'verify_effect')
        assert.strictEqual(effect(current, 'create_stock').certainty, 'none')

        const selected = await fixture.http(`/runs/${a}/recover`, {
          expected_run_revision: current.revision,
          assessment_keys: [attachment.operation_key],
        })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        await fixture.fake.fault('none')
        await dispatch(fixture, a)
        current = await run(fixture, a)
        attachment = effect(current, 'part_attachment')
        assert.deepEqual(
          [attachment.certainty, attachment.remote_pks, attachment.verification],
          ['confirmed', ['13001'], 'matches'],
        )
        await recover(fixture, a, [effect(current, 'create_stock').operation_key])
        assert.strictEqual((await run(fixture, a)).state, 'settled_complete')

        await fixture.stop()
        await fixture.restartFake()
        await fixture.start()
        await fixture.fake.fault('none')
        const { plan } = await loadRun(fixture.db.pool, a)
        assert.ok(isEffectsPlan(plan))
        const original = plan.partAttachments[0]
        let batch = (await fixture.http(`/batches/${capture.batch.id}`)).value as CaptureSnapshotDto
        const edit = async (change: Record<string, unknown>) => {
          const result = await fixture.http(`/batches/${batch.id}/edits`, {
            expected_revision: batch.revision,
            change,
          })
          assert.strictEqual(result.status, 200, JSON.stringify(result.value))
          batch = result.value as CaptureSnapshotDto
        }
        await edit({ kind: 'add_part', label: 'Existing Part from the first run' })
        const alias = batch.parts.find((part) => part.id !== original.partSubjectId)!
        const observed = await fixture.http(`/batches/${batch.id}/observations`, {
          model: 'part',
          pk: '8101',
        })
        assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
        await edit({
          kind: 'part',
          id: alias.id,
          choice: {
            mode: 'set',
            value: {
              observation_id: observed.value.id,
              target_context_id: observed.value.target_context_id,
              model: 'part',
              pk: '8101',
            },
          },
        })
        await edit({ kind: 'lot', id: capture.b.id, part_subject_id: alias.id })
        const media = mediaService(fixture.api.pool, fixture.config, fixture.store!)
        await editMedia(fixture.api.pool, fixture.config, batch.id, randomUUID(), {
          expected_revision: (await media.snapshot(batch.id)).revision,
          change: {
            kind: 'select_attachment',
            subject_id: alias.id,
            mode: 'selected',
            version_id: original.version.versionId,
            destination: 'part_attachment',
          },
        })
        if (!stage) {
          const scope = {
            expected_batch_revision: batch.revision,
            selected_lot_ids: [capture.b.id],
          }
          assert.strictEqual(
            (await fixture.http(`/batches/${batch.id}/reviews`, scope)).status,
            200,
          )
          const result = await fixture.http(`/batches/${batch.id}/preparations`, scope)
          assert.strictEqual(result.value.status, 'blocked', JSON.stringify(result.value))
          assert.deepEqual(
            result.value.issues.map((item: { code: string }) => item.code),
            ['part_transfer_upgrade_required'],
          )
          assert.strictEqual(await posts(fixture, '/api/attachment/'), 1)
          await edit({ kind: 'lot', id: capture.b.id, part_subject_id: original.partSubjectId })
        }
        const verifiedReads = async () =>
          (await fixture.fake.records())
            .filter(
              (row) =>
                row.method === 'GET' &&
                (row.path === '/api/attachment/13001/' ||
                  row.path === `/media/attachments/part/8101/bench-${original.artifactKey}.png`),
            )
            .map((row) => row.path)
        const beforeReview = (await verifiedReads()).length
        const b = await approve(fixture, batch, capture.b.id)
        const expectedReads = [
          '/api/attachment/13001/',
          `/media/attachments/part/8101/bench-${original.artifactKey}.png`,
        ]
        assert.deepEqual((await verifiedReads()).slice(beforeReview), expectedReads)
        const next = (await loadRun(fixture.db.pool, b)).plan
        assert.ok(isEffectsPlan(next))
        const prior = next.partAttachments[0].prior
        assert.ok(prior)
        assert.deepEqual(Object.keys(prior).sort(), [
          'artifactKey',
          'intentId',
          'operationKey',
          'pk',
          'runId',
        ])
        assert.strictEqual(prior.runId, a)
        await startRun(fixture, b)
        await dispatch(fixture, b)
        assert.deepEqual((await verifiedReads()).slice(beforeReview + 2), expectedReads)
        current = await run(fixture, b)
        assert.strictEqual(current.state, 'settled_complete')
        assert.deepEqual(
          current.supported_effects!.map((value) => value.kind),
          ['create_stock'],
        )
        assert.strictEqual(await posts(fixture, '/api/attachment/'), 1)
        assert.strictEqual(await posts(fixture, '/api/part/?tags=true'), 1)
        assert.strictEqual(await posts(fixture, '/api/stock/'), 2)
        const stored = await fixture.db.pool.query<{ part: string; bytes: Buffer }>(
          'SELECT part,bytes FROM fake_part_attachment',
        )
        assert.strictEqual(stored.rows.length, 1)
        assert.strictEqual(stored.rows[0].part, '8101')
        assert.ok(stored.rows[0].bytes.equals(png))
        // A separate Capture subject can now select the created Part by its resolved inventory PK.
        assert.deepEqual(
          (await fixture.db.pool.query('SELECT DISTINCT part FROM fake_stock')).rows,
          [{ part: '8101' }],
        )
        const lookup = (part: string) =>
          priorPartTransfer(fixture.db.pool, plan, {
            ...plan.partAttachments[0],
            partSubjectId: randomUUID(),
            destinationKey: `existing:${part}`,
            part,
            partOperationKey: null,
          })
        assert.strictEqual((await lookup('8101'))?.runId, a)
        assert.strictEqual(await lookup('8102'), null)
      } finally {
        await fixture.dispose()
      }
    })
  }

  test('a missing prior Part attachment blocks a later round without another upload', async () => {
    const fixture = await manualFixture({ media: true, effects: true })
    try {
      const capture = await createChoice(fixture)
      await selectPartAttachment(fixture, capture.batch.id, capture.batch.parts[0].id)
      const a = await approve(fixture, capture.batch, capture.a.id)
      await startRun(fixture, a)
      await dispatch(fixture, a)
      assert.strictEqual((await run(fixture, a)).state, 'settled_complete')
      await fixture.db.pool.query('DELETE FROM fake_part_attachment')
      const scope = {
        expected_batch_revision: capture.batch.revision,
        selected_lot_ids: [capture.b.id],
      }
      const reviewed = await fixture.http(`/batches/${capture.batch.id}/reviews`, scope)
      assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
      const prepared = await fixture.http(`/batches/${capture.batch.id}/preparations`, scope)
      assert.strictEqual(prepared.status, 200, JSON.stringify(prepared.value))
      assert.strictEqual(prepared.value.status, 'blocked')
      assert.deepEqual(
        prepared.value.issues.map((value: { code: string }) => value.code),
        ['known_attachment_changed'],
      )
      assert.strictEqual(await posts(fixture, '/api/attachment/'), 1)
      assert.strictEqual(await posts(fixture, '/api/stock/'), 1)
    } finally {
      await fixture.dispose()
    }
  })

  test('a Part attachment on a media-only deployment is a typed issue, never a silent omission', async () => {
    const fixture = await manualFixture({ media: true })
    try {
      const capture = await fixture.seedCapture()
      await selectPartAttachment(fixture, capture.batch.id, capture.batch.parts[0].id)
      const scope = {
        expected_batch_revision: capture.batch.revision,
        selected_lot_ids: [capture.a.id],
      }
      const reviewed = await fixture.http(`/batches/${capture.batch.id}/reviews`, scope)
      assert.strictEqual(reviewed.status, 409, JSON.stringify(reviewed.value))
      assert.strictEqual(reviewed.value.code, 'unsupported_part_attachment')
      const prepared = await fixture.http(`/batches/${capture.batch.id}/preparations`, scope)
      assert.strictEqual(prepared.status, 200, JSON.stringify(prepared.value))
      assert.strictEqual(prepared.value.status, 'blocked')
      assert.ok(
        prepared.value.issues.some(
          (value: { code: string }) => value.code === 'unsupported_part_attachment',
        ),
        JSON.stringify(prepared.value.issues),
      )
      assert.strictEqual(await posts(fixture, '/api/attachment/'), 0)
    } finally {
      await fixture.dispose()
    }
  })

  test('verifying a parameter checks it against its own create, even after its Part was found missing', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const capture = await createChoice(fixture)
      const runId = await approve(fixture, capture.batch, capture.a.id)
      const queued = await fixture.http(`/runs/${runId}/start`, {
        expected_run_revision: (await run(fixture, runId)).revision,
      })
      assert.strictEqual(queued.status, 200, JSON.stringify(queued.value))
      await dispatch(fixture, runId)
      const completed = await run(fixture, runId)
      assert.strictEqual(completed.state, 'settled_complete')
      const verify = async (key: string) => {
        const result = await fixture.http(`/runs/${runId}/recover`, {
          expected_run_revision: (await run(fixture, runId)).revision,
          assessment_keys: [key],
        })
        assert.strictEqual(result.status, 200, JSON.stringify(result.value))
        await dispatch(fixture, runId)
      }
      const byKind = (current: ManualRunDto, kind: string) =>
        current.supported_effects!.find((effect) => effect.kind === kind)!
      await fixture.fake.fault('part_not_found')
      await verify(byKind(completed, 'create_part').operation_key)
      await fixture.fake.fault('none')
      assert.strictEqual(
        byKind(await run(fixture, runId), 'create_part').verification,
        'missing_or_changed',
      )
      const parameter = byKind(await run(fixture, runId), 'parameter')
      assert.strictEqual(parameter.recovery_action, 'verify_effect')
      await verify(parameter.operation_key)
      const verified = await fixture.db.pool.query(
        `SELECT count(*)::int AS n FROM executor_supported_intent WHERE run_id=$1 AND operation_key=$2 AND kind='verify'`,
        [runId, parameter.operation_key],
      )
      assert.strictEqual(verified.rows[0].n, 1, 'the selected parameter was read')
      assert.strictEqual(byKind(await run(fixture, runId), 'parameter').verification, 'matches')
    } finally {
      await fixture.dispose()
    }
  })

  test('verification refuses a create intent whose bytes fail their digest, lack the approved values or name another record', async () => {
    for (const damage of ['digest', 'empty body', 'another Part'] as const) {
      const fixture = await manualFixture({ effects: true })
      try {
        const capture = await createChoice(fixture)
        const runId = await approve(fixture, capture.batch, capture.a.id)
        const queued = await fixture.http(`/runs/${runId}/start`, {
          expected_run_revision: (await run(fixture, runId)).revision,
        })
        assert.strictEqual(queued.status, 200, JSON.stringify(queued.value))
        await dispatch(fixture, runId)
        const parameter = (await run(fixture, runId)).supported_effects!.find(
          (effect) => effect.kind === 'parameter',
        )!
        const plan = (await loadRun(fixture.db.pool, runId)).plan
        assert.ok(isEffectsPlan(plan))
        const step = [...plan.effects, ...plan.operations].find(
          (item) => effectStepKey(item) === parameter.operation_key,
        )!
        const sentBody = async () =>
          sentCreateBody(
            fixture.db.pool,
            runId,
            plan,
            step,
            (await supportedStates(fixture.db.pool, runId, plan)).find(
              (state) => state.operationKey === parameter.operation_key,
            )!,
          )
        assert.ok(await sentBody(), 'the intact create is accepted')
        const intent = (
          await fixture.db.pool.query(
            `SELECT id,request_bytes FROM executor_supported_intent WHERE run_id=$1 AND operation_key=$2 AND kind='create'`,
            [runId, parameter.operation_key],
          )
        ).rows[0]
        const spec = JSON.parse(intent.request_bytes.toString('utf8'))
        const body =
          damage === 'digest'
            ? { ...spec.body, extra: 'x' }
            : damage === 'empty body'
              ? {}
              : { ...spec.body, model_id: '999999' }
        const bytes = Buffer.from(JSON.stringify({ ...spec, body }))
        // As a restored journal could hold it; the journal itself never rewrites an intent.
        const client = await fixture.db.pool.connect()
        try {
          await client.query("SET session_replication_role='replica'")
          await client.query(
            `UPDATE executor_supported_intent SET request_bytes=$2${damage === 'digest' ? '' : ',request_digest=sha256($2)'} WHERE id=$1`,
            [intent.id, bytes],
          )
        } finally {
          await client.query("SET session_replication_role='origin'")
          client.release()
        }
        await expect(sentBody(), damage).rejects.toThrow(/verification_binding_unavailable/)
      } finally {
        await fixture.dispose()
      }
    }
  })
})
