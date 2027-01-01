import { useSystemClock } from '#test/support/clocks.ts'
import { assert, afterAll, beforeAll, test, describe } from 'vitest'
import { DBOSClient } from '@dbos-inc/dbos-sdk'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import type {
  CaptureEditDto,
  CaptureSnapshotDto,
  ManualPreviewDto,
  ManualRunDto,
} from '@invimport/contracts'
import { until } from '@invimport/test-kit/io'
import { manualProcess } from '#test/support/manual-process.ts'
import { manualFixture } from '#test/support/manual.ts'
import { executeManualDispatch } from './runner/runner.service.ts'
import { ExternalGate } from '#/execution/ownership.service.ts'
import { seedPartAttachment, PART_ATTACHMENT_PNG } from '#test/support/part-attachment.ts'
import { installHostDecoder } from '#test/support/host-decoder.ts'
import { approval } from '#test/support/batch-routes.ts'
import { barcodeLinks, stockCreates } from '#test/support/stock-requests.ts'

useSystemClock()

type RecoveryKeys = { effect_keys: string[] } | { assessment_keys: string[] }

/** Selects a recovery as the operator does, again while the runner's own news moves the revision. */
async function sendRecovery(
  fixture: Awaited<ReturnType<typeof manualFixture>>,
  runId: string,
  keys: RecoveryKeys,
) {
  for (let tries = 0; ; tries += 1) {
    const { revision } = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
    const sent = await fixture.http(`/runs/${runId}/recover`, {
      expected_run_revision: revision,
      ...keys,
    })
    if (sent.status !== 412 || tries === 10) {
      return sent
    }
  }
}

async function recover(...selection: Parameters<typeof sendRecovery>) {
  const sent = await sendRecovery(...selection)
  assert.strictEqual(sent.status, 200, JSON.stringify(sent.value))
}

describe('manual-runner', () => {
  let hostDecoder: Awaited<ReturnType<typeof installHostDecoder>>

  beforeAll(async () => {
    hostDecoder = await installHostDecoder()
  })

  afterAll(async () => {
    await hostDecoder.restore()
  })

  async function prepared(
    fixture: Awaited<ReturnType<typeof manualFixture>>,
    batchId: string,
    revision: string,
    lotId: string,
  ) {
    const input = { expected_batch_revision: revision, selected_lot_ids: [lotId] }
    assert.strictEqual((await fixture.http(`/batches/${batchId}/reviews`, input)).status, 200)
    const result = await fixture.http(`/batches/${batchId}/preparations`, input)
    assert.strictEqual(result.value.status, 'prepared', JSON.stringify(result.value))
    return result.value.preparation as ManualPreviewDto
  }

  test(
    'separate web and runner retain a selected Part attachment across inspection, restart and a later round',
    { timeout: 90000 },
    async () => {
      const image = hostDecoder.image
      const fixture = await manualProcess(undefined, { media: true })
      try {
        await fixture.startWeb()
        const captured = await seedPartAttachment(fixture, image)
        const preview = await prepared(
          fixture,
          captured.batch.id,
          captured.batch.revision,
          captured.a.id,
        )
        const accepted = await fixture.http(
          `/preparations/${preview.id}/approvals`,
          approval(preview),
        )
        assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
        const runId = accepted.value.run_id as string
        let run = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
        assert.strictEqual(run.dispatch_state, 'not_requested')
        assert.strictEqual(
          (await fixture.fake.records()).filter((row) => row.method === 'POST').length,
          0,
        )
        await fixture.fake.fault('attachment_wrong_bytes')
        assert.strictEqual(
          (await fixture.http(`/runs/${runId}/start`, { expected_run_revision: run.revision }))
            .status,
          200,
        )
        await fixture.startRunner()
        run = await until(
          'run awaiting recovery',
          async () => (await fixture.http(`/runs/${runId}`)).value as ManualRunDto,
          (value) => value.state === 'recovery_required' && value.dispatch_state === 'finished',
        )
        const originalAttachment = run.supported_effects!.find(
          (effect) => effect.kind === 'part_attachment',
        )!
        assert.strictEqual(originalAttachment.certainty, 'unknown')
        assert.strictEqual(originalAttachment.recovery_action, 'verify_effect')
        assert.deepEqual(originalAttachment.remote_pks, ['13001'])
        await fixture.stopRunner()
        // The runner still works on the round's files after its dispatch has finished.
        run = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
        await fixture.stopWeb()
        await fixture.restartFake()
        await fixture.startWeb()
        await fixture.fake.fault('none')
        const restored = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
        assert.deepEqual(restored, run)
        await fixture.startRunner()
        await recover(fixture, runId, { assessment_keys: [originalAttachment.operation_key] })
        run = await until(
          'attachment effect confirmed',
          async () => (await fixture.http(`/runs/${runId}`)).value as ManualRunDto,
          (value) =>
            value.dispatch_state === 'finished' &&
            value.supported_effects!.some(
              (effect) =>
                effect.operation_key === originalAttachment.operation_key &&
                effect.certainty === 'confirmed',
            ),
        )
        const stock = run.supported_effects!.find((effect) => effect.kind === 'create_stock')!
        assert.strictEqual(stock.certainty, 'none')
        await recover(fixture, runId, { effect_keys: [stock.operation_key] })
        run = await until(
          'stock item made',
          async () => (await fixture.http(`/runs/${runId}`)).value as ManualRunDto,
          (value) => value.confirmed_stock_ids.length === 1 && value.dispatch_state === 'finished',
        )
        // Its barcode link is offered once the item is made.
        const link = run.supported_effects!.find((effect) => effect.kind === 'link_stock_barcode')!
        assert.strictEqual(link.recovery_action, 'resume_effect')
        await recover(fixture, runId, { effect_keys: [link.operation_key] })
        run = await until(
          'run settled complete',
          async () => (await fixture.http(`/runs/${runId}`)).value as ManualRunDto,
          (value) => value.state === 'settled_complete' && value.dispatch_state === 'finished',
        )
        assert.strictEqual(run.approval_id, accepted.value.approval_id)

        const next = await prepared(
          fixture,
          captured.batch.id,
          captured.batch.revision,
          captured.b.id,
        )
        const second = await fixture.http(`/preparations/${next.id}/approvals`, approval(next))
        assert.strictEqual(second.status, 200, JSON.stringify(second.value))
        const nextRun = (await fixture.http(`/runs/${second.value.run_id}`)).value as ManualRunDto
        assert.strictEqual(
          (
            await fixture.http(`/runs/${nextRun.run_id}/start`, {
              expected_run_revision: nextRun.revision,
            })
          ).status,
          200,
        )
        await until(
          'next run settled complete',
          async () => (await fixture.http(`/runs/${nextRun.run_id}`)).value as ManualRunDto,
          (value) => value.state === 'settled_complete' && value.dispatch_state === 'finished',
        )
        const posts = (await fixture.fake.records()).filter((row) => row.method === 'POST')
        assert.strictEqual(posts.filter((row) => row.path === '/api/part/?tags=true').length, 1)
        // The runner may also have sent the settled round's own files by now.
        const uploads = posts.filter(
          (row) => row.path === '/api/attachment/' && row.body.includes(PART_ATTACHMENT_PNG),
        )
        assert.strictEqual(uploads.length, 1)
        assert.strictEqual(posts.filter((row) => row.path === '/api/stock/').length, 2)
        const attachment = await fixture.db.pool.query<{ part: string }>(
          'SELECT model_id AS part FROM fake_attachment WHERE bytes = $1',
          [PART_ATTACHMENT_PNG],
        )
        assert.strictEqual(attachment.rows.length, 1)
        assert.strictEqual(attachment.rows[0].part, '8101')
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a Part deleted while its attachment is unknown settles through Review and frees the source',
    { timeout: 90000 },
    async () => {
      const fixture = await manualProcess(undefined, { media: true })
      try {
        await fixture.startWeb()
        const captured = await seedPartAttachment(fixture, hostDecoder.image)
        const { id: batchId, revision } = captured.batch
        const runNow = async (runId: string) =>
          (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
        // A barcode scan is a POST that changes nothing.
        const writes = async () =>
          (await fixture.fake.records()).filter(
            (row) => row.method !== 'GET' && row.path !== '/api/barcode/',
          ).length
        const start = async (preview: ManualPreviewDto) => {
          const path = `/preparations/${preview.id}/approvals`
          const accepted = await fixture.http(path, approval(preview))
          assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
          const { run_id: runId, revision: approved } = await runNow(accepted.value.run_id)
          const started = await fixture.http(`/runs/${runId}/start`, {
            expected_run_revision: approved,
          })
          assert.strictEqual(started.status, 200, JSON.stringify(started.value))
          return runId
        }

        await fixture.fake.fault('attachment_wrong_bytes')
        const runId = await start(await prepared(fixture, batchId, revision, captured.a.id))
        await fixture.startRunner()
        const unknown = await until(
          'run awaiting recovery',
          () => runNow(runId),
          (value) => value.state === 'recovery_required' && value.dispatch_state === 'finished',
        )
        await fixture.fake.fault('none')
        const attachment = unknown.supported_effects!.find(
          (effect) => effect.kind === 'part_attachment',
        )!
        assert.strictEqual(attachment.recovery_action, 'verify_effect')
        const [output] = unknown.part_outputs!
        assert.deepEqual([output.usable, output.remote_pks], [true, ['8101']])
        const sent = await writes()
        await fixture.fake.deletePart('8101')

        await recover(fixture, runId, { assessment_keys: [attachment.operation_key] })
        const settled = await until(
          'attachment settled',
          () => runNow(runId),
          (value) => value.state === 'settled_incomplete' && value.dispatch_state === 'finished',
        )

        const [deleted] = settled.part_outputs!
        assert.deepEqual(
          [deleted.certainty, deleted.usable, deleted.deleted, deleted.remote_pks],
          ['confirmed', false, true, ['8101']],
        )
        const effects = settled.supported_effects!
        const after = effects.find((effect) => effect.kind === 'part_attachment')!
        assert.strictEqual(after.conflict, 'attachment_parent_missing')
        const stock = effects.find((effect) => effect.kind === 'create_stock')!
        assert.deepEqual([stock.certainty, stock.target_deleted], ['none', true])
        assert.ok(
          effects.every(
            (effect) =>
              effect.recovery_action === null || effect.recovery_action === 'verify_effect',
          ),
        )
        const refused = await sendRecovery(fixture, runId, { effect_keys: [stock.operation_key] })
        assert.strictEqual(refused.status, 409, JSON.stringify(refused.value))
        assert.strictEqual(await writes(), sent, 'no write follows the deletion')

        // The deleted Part can't be reused, so the later lot goes to an existing one.
        const observed = await fixture.http(`/batches/${batchId}/observations`, {
          model: 'part',
          pk: '29',
        })
        assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
        let batch = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
        const edit = async (change: CaptureEditDto['change']) => {
          const edited = await fixture.http(`/batches/${batchId}/edits`, {
            expected_revision: batch.revision,
            change,
          })
          assert.strictEqual(edited.status, 200, JSON.stringify(edited.value))
          batch = edited.value as CaptureSnapshotDto
        }
        const scope = {
          expected_batch_revision: batch.revision,
          selected_lot_ids: [captured.b.id],
        }
        assert.strictEqual((await fixture.http(`/batches/${batchId}/reviews`, scope)).status, 200)
        const reused = await fixture.http(`/batches/${batchId}/preparations`, scope)
        assert.strictEqual(reused.value.code, 'prior_part_unconfirmed', JSON.stringify(reused))
        await edit({ kind: 'add_part', label: 'Another existing Part' })
        const other = batch.parts.find((part) => part.id !== captured.partId)!
        await edit({
          kind: 'part',
          id: other.id,
          choice: {
            mode: 'set',
            value: {
              observation_id: observed.value.id,
              target_context_id: observed.value.target_context_id,
              model: 'part',
              pk: '29',
            },
          },
        })
        await edit({ kind: 'lot', id: captured.b.id, part_subject_id: other.id })
        const laterRun = await start(
          await prepared(fixture, batchId, batch.revision, captured.b.id),
        )
        await until(
          'later round added',
          () => runNow(laterRun),
          (value) => value.state === 'settled_complete' && value.dispatch_state === 'finished',
        )
        assert.strictEqual(await writes(), sent + 2, 'its stock item and barcode link')
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'actual web and separately launched DBOS runner: approval-before-enqueue, restart/results/later round, original IDs and exact POST counts',
    { timeout: 60000 },
    async () => {
      const fixture = await manualProcess()
      let scheduler: DBOSClient | undefined
      try {
        await fixture.startWeb()
        const capture = await fixture.seedCapture()
        const preview = await prepared(
          fixture,
          capture.batch.id,
          capture.batch.revision,
          capture.a.id,
        )
        const accepted = await fixture.http(
          `/preparations/${preview.id}/approvals`,
          approval(preview),
        )
        assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
        assert.strictEqual(
          (
            await fixture.db.pool.query(
              'SELECT count(*)::int AS n FROM outbox WHERE acked_at IS NULL',
            )
          ).rows[0].n,
          1,
        )
        assert.strictEqual(
          (await fixture.fake.records()).filter((value) => value.method === 'POST').length,
          0,
        )
        // Actual web restart after approval, before either enqueue or physical apply.
        await fixture.stopWeb()
        await fixture.startWeb()
        assert.deepEqual(
          (await fixture.http(`/preparations/${preview.id}/approvals`, approval(preview))).value,
          accepted.value,
        )
        let run = (await fixture.http(`/runs/${accepted.value.run_id}`)).value as ManualRunDto
        assert.strictEqual(
          (await fixture.http(`/runs/${run.run_id}/start`, { expected_run_revision: run.revision }))
            .status,
          200,
        )
        await fixture.startRunner()
        run = await until(
          'run settled complete',
          async () => (await fixture.http(`/runs/${run.run_id}`)).value as ManualRunDto,
          (value) => value.state === 'settled_complete' && value.dispatch_state === 'finished',
        )
        assert.deepEqual(run.confirmed_stock_ids, ['7101'])
        assert.strictEqual((await stockCreates(fixture)).length, 1)
        scheduler = await DBOSClient.create({
          systemDatabaseUrl: fixture.scheduler.url,
          systemDatabasePoolSize: 1,
        })
        const command = (
          await fixture.db.pool.query(
            'SELECT c.* FROM executor_run r JOIN command c ON c.id=r.command_id WHERE r.id=$1',
            [run.run_id],
          )
        ).rows[0]
        const scheduled = await scheduler.getWorkflow(command.workflow_id)
        assert.deepEqual(scheduled?.input, [
          {
            approvalId: accepted.value.approval_id,
            planDigest: preview.plan_sha256,
            runId: run.run_id,
          },
        ])
        assert.strictEqual(
          (
            await fixture.db.pool.query('SELECT acked_at FROM outbox WHERE command_id=$1', [
              command.id,
            ])
          ).rows[0].acked_at instanceof Date,
          true,
        )
        // Result delivery is deliberately ignored; restart reads authoritative journal/cursor.
        await fixture.stopRunner()
        run = (await fixture.http(`/runs/${run.run_id}`)).value as ManualRunDto
        await fixture.stopWeb()
        await fixture.restartFake()
        await fixture.startWeb()
        const restored = (await fixture.http(`/runs/${run.run_id}`)).value as ManualRunDto
        assert.deepEqual(restored, run)
        await fixture.startRunner()
        const second = await prepared(
          fixture,
          capture.batch.id,
          capture.batch.revision,
          capture.b.id,
        )
        const acceptedB = await fixture.http(
          `/preparations/${second.id}/approvals`,
          approval(second),
        )
        assert.strictEqual(acceptedB.status, 200, JSON.stringify(acceptedB.value))
        const beforeB = (await fixture.http(`/runs/${acceptedB.value.run_id}`))
          .value as ManualRunDto
        assert.strictEqual(
          (
            await fixture.http(`/runs/${beforeB.run_id}/start`, {
              expected_run_revision: beforeB.revision,
            })
          ).status,
          200,
        )
        await until(
          'run before B settled',
          async () => (await fixture.http(`/runs/${beforeB.run_id}`)).value as ManualRunDto,
          (value) => value.state === 'settled_complete',
        )
        assert.deepEqual(await stockCreates(fixture), [
          { location: '43', part: '29', quantity: '17' },
          { location: '48', part: '29', quantity: '23' },
        ])
        const barcode = (lot: { contribution_key: string }) =>
          `bi1:${capture.batch.source_id}:${lot.contribution_key}`
        assert.deepEqual(await barcodeLinks(fixture), [
          { barcode: barcode(capture.a), stockitem: 7101 },
          { barcode: barcode(capture.b), stockitem: 7102 },
        ])
      } finally {
        await scheduler?.destroy()
        await fixture.dispose()
      }
    },
  )

  test(
    'actual physical no-effect checkpoint recovers through API under the original run/approval with exactly one create',
    { timeout: 30000 },
    async () => {
      const fixture = await manualFixture()
      const gate = new ExternalGate(fixture.gateRoot)
      const claim = await gate.claim()
      let child: ReturnType<typeof fork> | undefined
      let reaped = false
      try {
        const capture = await fixture.seedCapture()
        const preview = await prepared(
          fixture,
          capture.batch.id,
          capture.batch.revision,
          capture.a.id,
        )
        const accepted = await fixture.http(
          `/preparations/${preview.id}/approvals`,
          approval(preview),
        )
        assert.strictEqual(accepted.status, 200)
        child = fork(
          fileURLToPath(new URL('../../tests/support/workers/executor-worker.ts', import.meta.url)),
          [],
          {
            execArgv: ['--import', 'tsx'],
            env: { PATH: process.env.PATH },
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          },
        )
        const messages: { kind?: string; pid?: number }[] = []
        child.on('message', (message) => messages.push(message as { kind?: string; pid?: number }))
        const exited = once(child, 'exit')
        child.send({
          databaseUrl: fixture.apply.url,
          gateRoot: fixture.gateRoot,
          claimToken: claim.token,
          runId: accepted.value.run_id,
          profile: fixture.runnerConfig.profile,
          recoveryIds: [],
          pause: 'intent_committed',
          pauseKind: 'create',
        })
        await until(
          'writer paused',
          async () => messages,
          (value) => value.some((message) => message.kind === 'paused'),
        )
        const writer = messages.find((value) => value.kind === 'writer')!
        await fixture.db.pool.query('SELECT pg_terminate_backend($1)', [writer.pid])
        child.send({ resume: true })
        await exited
        reaped = true
        await claim.releaseAfterReap()
        const original = (await fixture.http(`/runs/${accepted.value.run_id}`))
          .value as ManualRunDto
        assert.strictEqual(original.state, 'settled_incomplete')
        assert.strictEqual(original.operations[0].certainty, 'none')
        assert.strictEqual((await stockCreates(fixture)).length, 0)
        const recovered = await fixture.http(`/runs/${original.run_id}/recover`, {
          expected_run_revision: original.revision,
          effect_keys: [capture.a.id],
        })
        assert.strictEqual(recovered.status, 200, JSON.stringify(recovered.value))
        assert.strictEqual(recovered.value.run_id, original.run_id)
        const command = (
          await fixture.db.pool.query(
            'SELECT c.workflow_id,c.payload_bytes FROM manual_dispatch d JOIN command c ON c.id=d.command_id WHERE d.run_id=$1',
            [original.run_id],
          )
        ).rows[0]
        const result = await executeManualDispatch(
          fixture.runner.pool,
          fixture.runnerConfig,
          command.workflow_id,
          JSON.parse(command.payload_bytes.toString()),
        )
        // Its stock item is made; the item's barcode link is a recovery of its own.
        assert.strictEqual(result.state, 'settled_incomplete')
        assert.deepEqual(result.confirmedStockIds, ['7101'])
        assert.strictEqual((await stockCreates(fixture)).length, 1)
        const selected = await fixture.db.pool.query(
          'SELECT operation_key, kind FROM executor_supported_recovery WHERE run_id=$1',
          [original.run_id],
        )
        assert.deepEqual(selected.rows, [{ operation_key: capture.a.id, kind: 'resume_effect' }])
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM manual_approval')).rows[0].n,
          1,
        )
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_run')).rows[0].n,
          1,
        )
      } finally {
        if (child && child.exitCode === null && child.signalCode === null) {
          const exited = once(child, 'exit')
          child.kill('SIGKILL')
          await exited
        }
        if (!reaped) {
          await claim.releaseAfterReap()
        }
        await fixture.dispose()
      }
    },
  )
})
