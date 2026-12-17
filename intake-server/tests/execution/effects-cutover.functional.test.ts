import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { copyFile, mkdir, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { canonical } from '@invimport/contracts/json'
import { CutoverBlockedError } from '#/execution/cutover.service.ts'
import {
  boundClaimRoot,
  fenceEffectsCutover,
  requireCutoverWriter,
  writerClaimHeld,
} from '#/execution/cutover-policy.service.ts'
import { transaction } from '#/db/database.ts'
import { loadRun, reserveApprovedStock, snapshot } from '#/execution/authority.service.ts'
import { buildStageEffectsPlan } from '#/execution/effects/stage-effects-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { bindEarlierClaimLocation } from '#/execution/cutover-bind.service.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { upgradeRetainedApply } from '#/operations/retained-apply.service.ts'
import { bindRetainedRunner } from '#/dev/retained-grants.ts'
import type { DevState } from '#/dev/state.ts'
import { isolatedDatabase, migrateBefore } from '#test/support/database.ts'
import { selectSupportedRecovery } from '#/execution/effects/effects-recovery.service.ts'
import { durableExclusive, ExternalGate, WriterConnection } from '#/execution/ownership.service.ts'
import { STAGE_EFFECTS_BUILD, STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import {
  bindManualClaimLocation,
  requireVerifyOnlySwitched,
  switchManualEffectsDeployment,
} from '#/review/cutover.service.ts'
import type { ManualRunnerConfig } from '#/review/runner.service.ts'
import { verifyEarlierRun, readOnlyTransport } from '#/execution/verification-entry.service.ts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { executeRun, requireRunProfile } from '#/execution/apply.service.ts'
import { MEDIA_CAPABILITY } from '#/execution/media-plan.ts'
import { seedReadyVersion } from '#test/support/stage-effects.ts'
import { manualFixture } from '#test/support/manual.ts'
import {
  approval,
  approved,
  cutoverFixture,
  dispatch,
  prepared,
  recover,
  run,
  start,
  stockAttachment,
} from '#test/support/effects-cutover.ts'

useSystemClock()

describe('effects-cutover', () => {
  async function blockers(promise: Promise<unknown>) {
    try {
      await promise
    } catch (error) {
      assert.ok(error instanceof CutoverBlockedError, String(error))
      return error.blockers.map((blocker) => blocker.reason).sort()
    }
    assert.fail('the switch was not refused')
  }

  test(
    'the fence refuses earlier-version approvals; a queued /2 run blocks the switch until it settles on its own runner',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        // Another batch, so another source, prepared before the fence and approved after it.
        const other = await fixture.seedCapture()
        const b = await prepared(fixture, other.batch, other.a.id)
        const a = await prepared(fixture, capture.batch, capture.a.id)
        const queued = await approved(fixture, a)
        await cutover.fence()
        const raced = await fixture.http(
          `/preparations/${b.id}/approvals`,
          approval(b),
          randomUUID(),
        )
        assert.strictEqual(raced.status, 409, JSON.stringify(raced.value))
        assert.strictEqual(raced.value.code, 'earlier_build_fenced')
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_run')).rows[0].n,
          1,
          'the racing approval reserved nothing',
        )
        assert.deepEqual(await blockers(cutover.switchDeployment()), ['queued'])
        await start(fixture, queued)
        assert.strictEqual((await dispatch(fixture, queued)).state, 'settled_complete')
        const switched = await cutover.switchDeployment()
        assert.deepEqual(switched.retiredRunIds, [])
        assert.match(
          await cutover.activation(),
          /bench-effects\/2/,
          'the switch writes no activation',
        )
        assert.deepEqual(await cutover.switchDeployment(), switched, 'the switch is idempotent')
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a cancelled /2 run offering a resume blocks the switch; after it settles the switch proceeds',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        const cancelled = await fixture.http(`/runs/${runId}/cancel`, {
          expected_run_revision: (await run(fixture, runId)).revision,
        })
        assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
        const current = await run(fixture, runId)
        assert.strictEqual(current.state, 'settled_incomplete')
        const resume = current.supported_effects!.find((effect) => effect.kind === 'create_stock')!
        assert.strictEqual(resume.recovery_action, 'resume_effect')
        await cutover.fence()
        assert.deepEqual(await blockers(cutover.switchDeployment()), ['write_recovery_offered'])
        const recovered = await recover(fixture, runId, { effect_keys: [resume.operation_key] })
        assert.strictEqual(recovered.status, 200, JSON.stringify(recovered.value))
        assert.deepEqual(await blockers(cutover.switchDeployment()), ['dispatch_active'])
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'an unknown create with several attributed records blocks the switch; one with a single attributed record does not',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const several = await approved(
          fixture,
          await prepared(fixture, capture.batch, capture.a.id),
        )
        await start(fixture, several)
        await fixture.fake.fault('stock_multiple')
        await dispatch(fixture, several).catch(() => undefined)
        await fixture.fake.fault('none')
        assert.strictEqual((await run(fixture, several)).state, 'recovery_required')
        await cutover.fence()
        assert.deepEqual(await blockers(cutover.switchDeployment()), ['recovery_required'])
      } finally {
        await fixture.dispose()
      }
      const single = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(single)
        const capture = await single.seedCapture()
        const runId = await approved(single, await prepared(single, capture.batch, capture.a.id))
        await start(single, runId)
        await single.fake.fault('malformed')
        await dispatch(single, runId).catch(() => undefined)
        await single.fake.fault('none')
        const current = await run(single, runId)
        assert.strictEqual(current.state, 'recovery_required')
        const stock = current.supported_effects!.find((effect) => effect.kind === 'create_stock')!
        assert.strictEqual(stock.recovery_action, 'verify_effect')
        await cutover.fence()
        assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [])
      } finally {
        await single.dispose()
      }
    },
  )

  test(
    'an unknown whose verification would unlock an untouched write blocks the switch until it is verified',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(
          fixture,
          await prepared(fixture, capture.batch, [capture.a.id, capture.b.id]),
        )
        await start(fixture, runId)
        await fixture.fake.fault('malformed')
        await dispatch(fixture, runId).catch(() => undefined)
        await fixture.fake.fault('none')
        const current = await run(fixture, runId)
        assert.strictEqual(current.state, 'recovery_required')
        const stocks = current.supported_effects!.filter((effect) => effect.kind === 'create_stock')
        assert.deepEqual(
          stocks.map((effect) => effect.recovery_action).sort(),
          [null, 'verify_effect'],
          'one create is unknown with one record, the other untouched',
        )
        await cutover.fence()
        assert.deepEqual(await blockers(cutover.switchDeployment()), ['recovery_required'])
        const unknown = stocks.find((effect) => effect.recovery_action === 'verify_effect')!
        const selected = await recover(fixture, runId, { assessment_keys: [unknown.operation_key] })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        await dispatch(fixture, runId)
        const resumed = (await run(fixture, runId)).supported_effects!.find(
          (effect) => effect.kind === 'create_stock' && effect.recovery_action === 'resume_effect',
        )
        assert.ok(
          resumed,
          'verification offers the untouched write while the earlier build may run it',
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'an attachment behind a verifiable unknown stock create blocks the switch until its verification and repair run',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true, media: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        await stockAttachment(fixture, capture.batch, capture.a.id)
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        await fixture.fake.fault('malformed')
        await dispatch(fixture, runId).catch(() => undefined)
        await fixture.fake.fault('none')
        const current = await run(fixture, runId)
        const stock = current.supported_effects!.find((effect) => effect.kind === 'create_stock')!
        assert.strictEqual(stock.recovery_action, 'verify_effect')
        assert.strictEqual(current.attachments![0].certainty, 'none')
        await cutover.fence()
        assert.deepEqual(await blockers(cutover.switchDeployment()), ['recovery_required'])
        const verify = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
        assert.strictEqual(verify.status, 200, JSON.stringify(verify.value))
        await dispatch(fixture, runId)
        const verified = await run(fixture, runId)
        assert.strictEqual(verified.attachments![0].recovery_action, 'repair_attachment')
        assert.deepEqual(await blockers(cutover.switchDeployment()), ['write_recovery_offered'])
        const repair = await recover(fixture, runId, {
          attachment_keys: [verified.attachments![0].artifact_key],
        })
        assert.strictEqual(repair.status, 200, JSON.stringify(repair.value))
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'an unattributable unknown beside an untouched create, which can never resume, is retired at the switch',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(
          fixture,
          await prepared(fixture, capture.batch, [capture.a.id, capture.b.id]),
        )
        await start(fixture, runId)
        await fixture.fake.fault('drop_response')
        await dispatch(fixture, runId).catch(() => undefined)
        await fixture.fake.fault('none')
        const stocks = (await run(fixture, runId)).supported_effects!.filter(
          (effect) => effect.kind === 'create_stock',
        )
        assert.deepEqual(stocks.map((effect) => effect.certainty).sort(), ['none', 'unknown'])
        assert.deepEqual(stocks.find((effect) => effect.certainty === 'unknown')!.remote_pks, [])
        await cutover.fence()
        assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [runId])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a retained media run whose attachment verification would offer a repair blocks the switch until both run',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ media: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        await stockAttachment(fixture, capture.batch, capture.a.id)
        await stockAttachment(fixture, capture.batch, capture.b.id)
        const runId = await approved(
          fixture,
          await prepared(fixture, capture.batch, [capture.a.id, capture.b.id]),
        )
        assert.strictEqual(
          (await loadRun(fixture.db.pool, runId)).plan.version,
          'bench-media-plan/1',
        )
        await start(fixture, runId)
        await fixture.fake.fault('attachment_drop_response')
        await dispatch(fixture, runId).catch(() => undefined)
        await fixture.fake.fault('none')
        const journal = await snapshot(fixture.db.pool, runId)
        assert.strictEqual(journal.state, 'recovery_required')
        assert.deepEqual(
          journal.operations.map((operation) => operation.certainty),
          ['confirmed', 'confirmed'],
        )
        assert.deepEqual(journal.attachments.map((attachment) => attachment.certainty).sort(), [
          'none',
          'unknown',
        ])
        await cutover.fence()
        assert.deepEqual(await blockers(cutover.switchDeployment()), ['recovery_required'])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a legacy stock dispatch interrupted before it journalled anything drains by cancellation and recovery, then the switch proceeds',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({})
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        // As the runner leaves a dispatch it claimed whose child may have died before its first intent.
        await fixture.db.pool.query(
          `UPDATE manual_dispatch SET state='interrupted',safe_code='original_run_inspection_required'
         WHERE id=(SELECT id FROM manual_dispatch WHERE run_id=$1 ORDER BY sequence DESC LIMIT 1)`,
          [runId],
        )
        assert.strictEqual((await snapshot(fixture.db.pool, runId)).state, 'queued')
        await cutover.fence()
        // Its child may still be alive, so nothing is offered until the run is cancelled.
        assert.strictEqual((await run(fixture, runId)).operations[0].recovery_allowed, false)
        const cancelled = await fixture.http(`/runs/${runId}/cancel`, {
          expected_run_revision: (await run(fixture, runId)).revision,
        })
        assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
        const operation = (await run(fixture, runId)).operations[0]
        assert.strictEqual(
          operation.recovery_allowed,
          true,
          JSON.stringify(await run(fixture, runId)),
        )
        const selected = await recover(fixture, runId, {
          operation_keys: [operation.operation_key],
        })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a legacy stock run interrupted before its first create is recovered on the earlier runner, then the switch proceeds',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({})
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        assert.strictEqual(
          (await loadRun(fixture.db.pool, runId)).plan.version,
          'bench-stock-plan/1',
        )
        await start(fixture, runId)
        await fixture.fake.fault('read_unavailable')
        await dispatch(fixture, runId).catch(() => undefined)
        await fixture.fake.fault('none')
        // As the runner leaves a dispatch whose child died: interrupted, the create untouched.
        await fixture.db.pool.query(
          `UPDATE manual_dispatch SET state='interrupted',safe_code='original_run_inspection_required'
         WHERE id=(SELECT id FROM manual_dispatch WHERE run_id=$1 ORDER BY sequence DESC LIMIT 1)`,
          [runId],
        )
        assert.strictEqual((await snapshot(fixture.db.pool, runId)).state, 'settled_incomplete')
        await cutover.fence()
        assert.deepEqual(await blockers(cutover.switchDeployment()), ['write_recovery_offered'])
        const interrupted = await run(fixture, runId)
        const operation = interrupted.operations[0]
        assert.strictEqual(
          operation.recovery_allowed,
          true,
          'the untouched create is offered for recovery',
        )
        const selected = await recover(fixture, runId, {
          operation_keys: [operation.operation_key],
        })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a legacy stock create left unknown with one PK, which no verifier can settle, is retired at the switch',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ media: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        assert.strictEqual(
          (await loadRun(fixture.db.pool, runId)).plan.version,
          'bench-media-plan/1',
        )
        await start(fixture, runId)
        await fixture.fake.fault('malformed')
        await dispatch(fixture, runId).catch(() => undefined)
        await fixture.fake.fault('none')
        const journal = await snapshot(fixture.db.pool, runId)
        assert.strictEqual(journal.state, 'recovery_required')
        const stock = journal.operations[0]
        assert.strictEqual(stock.certainty, 'unknown')
        assert.ok(stock.remotePk, 'the incomplete response attributed one record')
        await cutover.fence()
        assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [runId])
        const retired = await fixture.db.pool.query(
          'SELECT reason FROM executor_run_retirement WHERE run_id=$1',
          [runId],
        )
        assert.strictEqual(retired.rows[0].reason, 'unverifiable_unknown')
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'an earlier run with no verifiable record is retired at the switch, keeping its journal and history block',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        await fixture.fake.fault('drop_response')
        await dispatch(fixture, runId).catch(() => undefined)
        await fixture.fake.fault('none')
        const before = await run(fixture, runId)
        assert.strictEqual(before.state, 'recovery_required')
        const stock = before.supported_effects!.find((effect) => effect.kind === 'create_stock')!
        assert.deepEqual(
          [stock.certainty, stock.remote_pks, stock.recovery_action],
          ['unknown', [], null],
        )
        await cutover.fence()
        const switched = await cutover.switchDeployment()
        assert.deepEqual(switched.retiredRunIds, [runId])
        const retired = await fixture.db.pool.query(
          'SELECT reason FROM executor_run_retirement WHERE run_id=$1',
          [runId],
        )
        assert.deepEqual(retired.rows, [{ reason: 'unattributable_unknown' }])
        const after = await run(fixture, runId)
        assert.strictEqual(after.state, 'recovery_required', 'the journal is unchanged')
        assert.deepEqual(after.supported_effects, before.supported_effects)
        const again = await fixture.http(`/batches/${capture.batch.id}/reviews`, {
          expected_batch_revision: capture.batch.revision,
          selected_lot_ids: [capture.a.id],
        })
        assert.strictEqual(again.status, 409, 'the contribution history still blocks the lot')
        assert.strictEqual(
          (await fixture.fake.records()).filter((record) => record.method === 'POST').length,
          1,
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'the switch waits for the earlier writer to exit while its request is held open and cancellation is requested',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        await cutover.fence()
        await fixture.fake.fault('hold_response')
        const applying = dispatch(fixture, runId)
        // Observed below; a failed assertion before then must not leave it unhandled.
        applying.catch(() => undefined)
        const deadline = Date.now() + 30000
        while (!(await fixture.fake.records()).some((record) => record.method === 'POST')) {
          assert.ok(Date.now() < deadline, 'the held create never arrived')
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        const cancelled = await fixture.http(`/runs/${runId}/cancel`, {
          expected_run_revision: (await run(fixture, runId)).revision,
        })
        assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
        const stopping = await run(fixture, runId)
        assert.deepEqual(
          [stopping.cancellation_requested, stopping.dispatch_state],
          [true, 'running'],
          'cancellation is requested while the authorized create is still open',
        )
        const held = await blockers(cutover.switchDeployment())
        assert.ok(held.includes('writer_claim_held'), held.join(','))
        assert.ok(held.includes('dispatch_active'), held.join(','))
        await fixture.fake.fault('none')
        assert.strictEqual((await applying).state, 'settled_complete')
        assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'after the switch a completed /2 run is verified read-only beside the /3 writer, and no earlier write is dispatchable',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true, media: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        await stockAttachment(fixture, capture.batch, capture.a.id)
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        const completed = await run(fixture, runId)
        const stock = completed.supported_effects!.find((effect) => effect.kind === 'create_stock')!
        assert.strictEqual(stock.recovery_action, 'verify_effect')
        assert.strictEqual(completed.attachments![0].recovery_action, 'verify_attachment')
        await cutover.fence()
        await cutover.switchDeployment()
        await cutover.provisionStage()
        // The /3 writer holds its host claim and advisory connection throughout.
        const gate = new ExternalGate(fixture.gateRoot)
        const claim = await gate.claim()
        const writer = new WriterConnection(fixture.apply.url)
        await writer.acquire(cutover.stage.id)
        const owner = await readFile(join(fixture.gateRoot, 'writer', 'owner'), 'utf8')
        const verifyOnly = { ...fixture.runnerConfig, verifyOnly: true as const }
        try {
          const writesBefore = (await fixture.fake.records()).filter(
            (r) => r.method !== 'GET',
          ).length
          const effect = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
          assert.strictEqual(effect.status, 200, JSON.stringify(effect.value))
          await dispatch(fixture, runId, verifyOnly)
          const receiptsBefore = (
            await fixture.db.pool.query(
              'SELECT count(*)::int AS n FROM executor_attachment_verification WHERE run_id=$1',
              [runId],
            )
          ).rows[0].n
          const attachmentReadsBefore = (await fixture.fake.records()).filter(
            (r) => r.method === 'GET' && r.path.startsWith('/api/stock/attachment/'),
          ).length
          const attachment = await recover(fixture, runId, {
            attachment_keys: [completed.attachments![0].artifact_key],
          })
          assert.strictEqual(attachment.status, 200, JSON.stringify(attachment.value))
          await dispatch(fixture, runId, verifyOnly)
          // The attachment was read again after the switch, with a receipt of its own.
          assert.ok(
            (await fixture.fake.records()).filter(
              (r) => r.method === 'GET' && r.path.startsWith('/api/stock/attachment/'),
            ).length > attachmentReadsBefore,
          )
          assert.strictEqual(
            (
              await fixture.db.pool.query(
                'SELECT count(*)::int AS n FROM executor_attachment_verification WHERE run_id=$1',
                [runId],
              )
            ).rows[0].n,
            receiptsBefore + 1,
          )
          const verified = await run(fixture, runId)
          assert.strictEqual(
            verified.supported_effects!.find((item) => item.kind === 'create_stock')!.verification,
            'matches',
          )
          assert.strictEqual(verified.attachments![0].verification, 'matches')
          assert.strictEqual(
            (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
            writesBefore,
            'verification sends only reads',
          )
          assert.strictEqual(
            await readFile(join(fixture.gateRoot, 'writer', 'owner'), 'utf8'),
            owner,
            'the /3 writer claim is unchanged',
          )
          await writer.check()
          const journalled = await fixture.db.pool.query(
            `SELECT kind FROM executor_supported_intent WHERE run_id=$1 AND recovery_id IS NOT NULL`,
            [runId],
          )
          assert.ok(journalled.rows.length > 0)
          assert.ok(journalled.rows.every((row) => row.kind === 'verify' || row.kind === 'read'))
          // A write recovery of the earlier build is refused once the switch is recorded.
          const fenced = await fixture.db.pool.query(
            "SELECT count(*)::int AS n FROM executor_supported_recovery WHERE run_id=$1 AND kind='resume_effect'",
            [runId],
          )
          assert.strictEqual(fenced.rows[0].n, 0)
          await expect(
            verifyEarlierRun(
              {
                pool: fixture.apply.pool,
                profile: fixture.runnerConfig.profile,
                stopped: () => false,
              },
              runId,
              [randomUUID()],
            ),
          ).rejects.toThrow(/verification_only_required/)
          const facade = readOnlyTransport(inventoryTransport(fixture.runnerConfig.profile))
          await expect(facade.sendStock(fixture.runnerConfig.profile, '{}')).rejects.toThrow(
            /verification_is_read_only/,
          )
          assert.strictEqual(
            (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
            writesBefore,
          )
        } finally {
          await writer.close()
          await claim.releaseAfterReap()
        }
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'after the switch a retained media plan’s attachment is verified read-only, settling with no send',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ media: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        await stockAttachment(fixture, capture.batch, capture.a.id)
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        assert.strictEqual(
          (await loadRun(fixture.db.pool, runId)).plan.version,
          'bench-media-plan/1',
        )
        await start(fixture, runId)
        // The attachment's ACK is lost: its stock is confirmed, the attachment unknown.
        await fixture.fake.fault('attachment_drop_response')
        await dispatch(fixture, runId).catch(() => undefined)
        await fixture.fake.fault('none')
        const completed = await run(fixture, runId)
        assert.strictEqual(completed.state, 'recovery_required')
        assert.strictEqual(completed.attachments![0].certainty, 'unknown')
        assert.strictEqual(completed.attachments![0].recovery_action, 'verify_attachment')
        await cutover.fence()
        await cutover.switchDeployment()
        await cutover.provisionStage()
        const gate = new ExternalGate(fixture.gateRoot)
        const claim = await gate.claim()
        const writer = new WriterConnection(fixture.apply.url)
        await writer.acquire(cutover.stage.id)
        const owner = await readFile(join(fixture.gateRoot, 'writer', 'owner'), 'utf8')
        try {
          const writesBefore = (await fixture.fake.records()).filter(
            (r) => r.method !== 'GET',
          ).length
          const readsBefore = (await fixture.fake.records()).filter(
            (r) => r.method === 'GET',
          ).length
          const receiptsBefore = (
            await fixture.db.pool.query(
              'SELECT count(*)::int AS n FROM executor_attachment_verification WHERE run_id=$1',
              [runId],
            )
          ).rows[0].n
          const requested = await recover(fixture, runId, {
            attachment_keys: [completed.attachments![0].artifact_key],
          })
          assert.strictEqual(requested.status, 200, JSON.stringify(requested.value))
          // Verification never reads the old upload store, so an unreachable one doesn't stop it.
          const unreachable = join(fixture.root, 'unmounted')
          await writeFile(unreachable, '', { mode: 0o600 })
          const settled = await dispatch(fixture, runId, {
            ...fixture.runnerConfig,
            mediaBlobRoot: join(unreachable, 'blobs'),
            verifyOnly: true as const,
          })
          assert.strictEqual(settled.state, 'settled_complete')
          const verified = await run(fixture, runId)
          assert.strictEqual(verified.attachments![0].verification, 'matches')
          assert.strictEqual(verified.attachments![0].certainty, 'confirmed')
          assert.ok(
            (await fixture.fake.records()).filter((r) => r.method === 'GET').length > readsBefore,
            'verification read the attachment',
          )
          const receipts = await fixture.db.pool.query(
            'SELECT count(*)::int AS n FROM executor_attachment_verification WHERE run_id=$1',
            [runId],
          )
          assert.strictEqual(receipts.rows[0].n, receiptsBefore + 1, 'one new verification receipt')
          const latest = await fixture.db.pool.query(
            'SELECT state,safe_code FROM manual_dispatch WHERE run_id=$1 ORDER BY sequence DESC LIMIT 1',
            [runId],
          )
          assert.deepEqual(latest.rows[0], { state: 'finished', safe_code: null })
          assert.strictEqual(
            (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
            writesBefore,
            'verification sends only reads',
          )
          assert.strictEqual(
            await readFile(join(fixture.gateRoot, 'writer', 'owner'), 'utf8'),
            owner,
            'the /3 writer claim is unchanged',
          )
          await writer.check()
        } finally {
          await writer.close()
          await claim.releaseAfterReap()
        }
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'after a real /2 drain and the switch, a whole /3 add-stock plan runs on the same target and gate',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true, media: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        await stockAttachment(fixture, capture.batch, capture.a.id)
        const earlierRun = await approved(
          fixture,
          await prepared(fixture, capture.batch, capture.a.id),
        )
        await cutover.fence()
        await start(fixture, earlierRun)
        assert.strictEqual((await dispatch(fixture, earlierRun)).state, 'settled_complete')
        assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [])
        await cutover.provisionStage()

        await fixture.fake.seedMatch({ parts: [{ pk: 144, name: 'RES-0144', image: null }] })
        const partVersion = await seedReadyVersion(
          fixture,
          capture.batch.id,
          'image/png',
          Buffer.from(`part image ${randomUUID()}`),
        )
        const stockVersion = await seedReadyVersion(
          fixture,
          capture.batch.id,
          'image/png',
          Buffer.from(`stock image ${randomUUID()}`),
        )
        const source = (
          await fixture.db.pool.query<{ source_id: string; original_key: string }>(
            `SELECT s.source_id,s.original_key FROM executor_source s
           JOIN capture_batch b ON b.source_id=s.source_id WHERE b.id=$1`,
            [capture.batch.id],
          )
        ).rows[0]
        const operation = {
          operationKey: capture.b.id,
          contributionKey: capture.b.contribution_key,
          part: '144',
          partOperationKey: null,
          location: '43',
          locationOperationKey: null,
          quantity: '23',
          barcode: contributionBarcode(source.original_key, capture.b.contribution_key),
        }
        const built = buildStageEffectsPlan({
          deploymentId: cutover.stage.id,
          targetId: cutover.earlier.target_id,
          contextId: cutover.earlier.context_id,
          epoch: cutover.stage.epoch,
          continuity: cutover.earlier.continuity,
          sourceId: source.source_id,
          originalSourceKey: source.original_key,
          mediaConfigured: true,
          mediaInputsDigest: 'e'.repeat(64),
          parts: [],
          partAttachments: [],
          locations: [],
          companies: [],
          operations: [operation],
          evidence: [partVersion, stockVersion],
          attachments: [
            {
              ...stockVersion,
              artifactKey: randomUUID(),
              stockOperationKey: operation.operationKey,
              destination: 'stock_attachment',
            },
          ],
          partImages: [
            {
              partSubjectId: capture.partId,
              part: '144',
              partOperationKey: null,
              version: partVersion,
              expected: { image: null },
            },
          ],
          gapsFills: [],
        })
        const stageRun = randomUUID()
        await transaction(fixture.db.pool, (client) =>
          reserveApprovedStock(client, {
            approvalId: randomUUID(),
            preparationId: randomUUID(),
            runId: stageRun,
            commandId: randomUUID(),
            actorId: fixture.identity.actor,
            bytes: built.bytes,
            digest: built.digest,
          }),
        )
        const writesBefore = (await fixture.fake.records()).filter((r) => r.method !== 'GET').length
        // The /3 child: the same gate directory and target, under the /3 deployment's writer.
        const gate = new ExternalGate(fixture.gateRoot)
        const claim = await gate.claim()
        const writer = new WriterConnection(fixture.apply.url)
        try {
          await writer.acquire(cutover.stage.id)
          const result = await executeRun(
            {
              pool: fixture.apply.pool,
              writer,
              gate,
              claimToken: claim.token,
              profile: {
                ...fixture.runnerConfig.profile,
                attachmentCapability: MEDIA_CAPABILITY,
                effectsCapability: STAGE_EFFECTS_CAPABILITY,
              },
              stopped: () => false,
              mediaStore: fixture.store,
            },
            stageRun,
            [],
          )
          assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
        } finally {
          await writer.close()
          await claim.releaseAfterReap()
        }
        const writes = (await fixture.fake.records()).filter((r) => r.method !== 'GET')
        assert.deepEqual(
          writes.slice(writesBefore).map((record) => `${record.method} ${record.path}`),
          ['PATCH /api/part/144/', 'POST /api/stock/', 'POST /api/stock/attachment/'],
        )
        assert.strictEqual(
          (await loadRun(fixture.db.pool, stageRun)).plan.deploymentId,
          cutover.stage.id,
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'after the switch an earlier-build resume is refused and the earlier writer cannot pass the gate',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        await fixture.fake.fault('malformed')
        await dispatch(fixture, runId).catch(() => undefined)
        await fixture.fake.fault('none')
        await cutover.fence()
        await cutover.switchDeployment()
        await cutover.provisionStage()
        const stock = (await run(fixture, runId)).supported_effects!.find(
          (effect) => effect.kind === 'create_stock',
        )!
        await expect(
          transaction(fixture.db.pool, (client) =>
            selectSupportedRecovery(
              client,
              runId,
              stock.operation_key,
              fixture.identity.actor,
              'resume_effect',
            ),
          ),
        ).rejects.toThrow(/earlier_build_fenced/)
        const plan = (await loadRun(fixture.db.pool, runId)).plan
        await expect(
          new ExternalGate(fixture.gateRoot).check(fixture.db.pool, plan),
          'the earlier activation is revoked',
        ).rejects.toThrow(/external_epoch_mismatch/)
        await expect(requireCutoverWriter(fixture.db.pool, plan)).rejects.toThrow(
          /earlier_build_fenced/,
        )
        const verified = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
        assert.strictEqual(verified.status, 200, JSON.stringify(verified.value))
        await dispatch(fixture, runId, { ...fixture.runnerConfig, verifyOnly: true })
        assert.strictEqual(
          (await run(fixture, runId)).supported_effects!.find((e) => e.kind === 'create_stock')!
            .verification,
          'matches',
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  /** A second, independently provisioned gate directory enabling the `/3` deployment. */
  async function stageGate(
    fixture: Awaited<ReturnType<typeof manualFixture>>,
    cutover: Awaited<ReturnType<typeof cutoverFixture>>,
  ) {
    const root = join(fixture.root, 'stage-gate')
    await mkdir(join(root, 'witnesses'), { recursive: true, mode: 0o700 })
    await durableExclusive(
      join(root, 'activation.json'),
      canonical({
        enabled: true,
        deploymentId: cutover.stage.id,
        epoch: cutover.stage.epoch,
        targetId: cutover.earlier.target_id,
        contextId: cutover.earlier.context_id,
        origin: cutover.stage.origin,
        continuity: cutover.earlier.continuity,
        build: STAGE_EFFECTS_BUILD,
        capability: STAGE_EFFECTS_CAPABILITY,
      }),
    )
    return root
  }

  test(
    'with an earlier deployment the /3 writer waits for the recorded switch, and the switch checks the target’s claim, not a caller path',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const stageRoot = await stageGate(fixture, cutover)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        const earlierPlan = (await loadRun(fixture.db.pool, runId)).plan
        const stagePlan = {
          ...earlierPlan,
          deploymentId: cutover.stage.id,
          epoch: cutover.stage.epoch,
          build: STAGE_EFFECTS_BUILD,
          capability: STAGE_EFFECTS_CAPABILITY,
        } as typeof earlierPlan
        await start(fixture, runId)
        await fixture.fake.fault('hold_response')
        const applying = dispatch(fixture, runId)
        applying.catch(() => undefined)
        const deadline = Date.now() + 30000
        while (!(await fixture.fake.records()).some((record) => record.method === 'POST')) {
          assert.ok(Date.now() < deadline, 'the held create never arrived')
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        const stageGateCheck = new ExternalGate(stageRoot)
        const stageClaim = await stageGateCheck.claim()
        try {
          await expect(
            stageGateCheck.check(fixture.apply.pool, stagePlan),
            'no cutover recorded: the /3 writer may not write beside the earlier deployment',
          ).rejects.toThrow(/cutover_not_switched/)
          await cutover.fence()
          await expect(stageGateCheck.check(fixture.apply.pool, stagePlan)).rejects.toThrow(
            /cutover_not_switched/,
          )
          // A caller can't point the switch at a directory without the earlier writer's claim.
          const misdirected = { cutoverId: cutover.cutoverId, gateRoot: stageRoot }
          await stageClaim.releaseAfterReap()
          const held = await blockers(switchManualEffectsDeployment(fixture.db.pool, misdirected))
          assert.ok(held.includes('writer_claim_held'), held.join(','))
        } finally {
          await stageClaim.releaseAfterReap().catch(() => undefined)
        }
        await fixture.fake.fault('none')
        assert.strictEqual((await applying).state, 'settled_complete')
        assert.strictEqual(
          (await fixture.fake.records()).filter((record) => record.method === 'POST').length,
          1,
          'only the earlier writer sent',
        )
        await cutover.switchDeployment()
        await expect(
          new ExternalGate(stageRoot).check(fixture.apply.pool, stagePlan),
          'after the switch the /3 writer must use the target’s claim directory',
        ).rejects.toThrow(/writer_claim_location_mismatch/)
        await cutover.provisionStage()
        await new ExternalGate(fixture.gateRoot).check(fixture.apply.pool, stagePlan)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'read-only verification refuses a profile that is not the retained deployment’s before any intent or request',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      const stray: string[] = []
      const other = createServer((request, response) => {
        stray.push(`${request.method} ${request.url}`)
        response.writeHead(503).end()
      })
      await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        const stock = (await run(fixture, runId)).supported_effects!.find(
          (effect) => effect.kind === 'create_stock',
        )!
        await cutover.fence()
        await cutover.switchDeployment()
        const selected = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        const recoveryIds = (
          await fixture.db.pool.query(
            "SELECT id FROM executor_supported_recovery WHERE run_id=$1 AND kind='verify_effect'",
            [runId],
          )
        ).rows.map((row) => row.id as string)
        const requestsBefore = (await fixture.fake.records()).length
        const intents = async () =>
          (
            await fixture.db.pool.query(
              'SELECT count(*)::int AS n FROM executor_supported_intent WHERE run_id=$1',
              [runId],
            )
          ).rows[0].n
        const intentsBefore = await intents()
        const address = other.address() as AddressInfo
        const elsewhere = {
          ...fixture.runnerConfig.profile,
          origin: `http://127.0.0.1:${address.port}`,
        }
        await expect(
          verifyEarlierRun(
            { pool: fixture.apply.pool, profile: elsewhere, stopped: () => false },
            runId,
            recoveryIds,
          ),
        ).rejects.toThrow(/apply_profile_mismatch/)
        assert.deepEqual(stray, [], 'the second fake received nothing')
        assert.strictEqual(
          (await fixture.fake.records()).length,
          requestsBefore,
          'nor did the first',
        )
        assert.strictEqual(await intents(), intentsBefore, 'no read intent was journalled')
      } finally {
        await new Promise((resolve) => other.close(resolve))
        await fixture.dispose()
      }
    },
  )

  test(
    'the fence refuses a /3 deployment of the same target on another inventory listener',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const earlier = (
          await fixture.db.pool.query('SELECT * FROM executor_deployment WHERE id=$1', [
            fixture.runnerConfig.deploymentId,
          ])
        ).rows[0]
        // Another owned inventory: a free loopback port no deployment names.
        const elsewhere = createServer()
        await new Promise<void>((resolve) => elsewhere.listen(0, '127.0.0.1', resolve))
        const port = (elsewhere.address() as AddressInfo).port
        await new Promise<void>((resolve) => elsewhere.close(() => resolve()))
        const stageId = randomUUID()
        await fixture.db.pool.query(
          'INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
          [
            stageId,
            randomUUID(),
            earlier.target_id,
            earlier.context_id,
            `http://127.0.0.1:${port}`,
            earlier.continuity,
            STAGE_EFFECTS_BUILD,
            STAGE_EFFECTS_CAPABILITY,
          ],
        )
        await expect(
          transaction(fixture.db.pool, (client) =>
            fenceEffectsCutover(client, {
              cutoverId: randomUUID(),
              targetId: earlier.target_id,
              deploymentId: stageId,
              actorId: fixture.identity.actor,
            }),
          ),
        ).rejects.toThrow(/cutover_inventory_mismatch/)
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_effects_cutover'))
            .rows[0].n,
          0,
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'one origin serves one target: neither build can be provisioned on it under another target id',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const earlier = (
          await fixture.db.pool.query('SELECT * FROM executor_deployment WHERE id=$1', [
            fixture.runnerConfig.deploymentId,
          ])
        ).rows[0]
        async function target() {
          const ids = { target: randomUUID(), context: randomUUID() }
          // The target and its current context reference each other; the check waits for COMMIT.
          await transaction(fixture.db.pool, async (client) => {
            await client.query(
              'INSERT INTO target(id,current_context_id,profile) VALUES ($1,$2,$3)',
              [ids.target, ids.context, 'owned-disposable'],
            )
            await client.query('INSERT INTO target_context VALUES ($1,$2,1,$3)', [
              ids.context,
              ids.target,
              Buffer.alloc(32),
            ])
          })
          return ids
        }
        async function deployment(
          ids: { target: string; context: string },
          origin: string,
          build: string,
          capability: string,
        ) {
          return fixture.db.pool.query(
            'INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
            [
              randomUUID(),
              randomUUID(),
              ids.target,
              ids.context,
              origin,
              'other',
              build,
              capability,
            ],
          )
        }
        // A /3 deployment for another target on the earlier deployment's origin.
        const other = await target()
        await expect(
          deployment(other, earlier.origin, STAGE_EFFECTS_BUILD, STAGE_EFFECTS_CAPABILITY),
        ).rejects.toThrow(/deployment_origin_bound_to_another_target/)
        // And the other way round: an earlier build beside a /3 deployment of another target.
        const origin = 'http://127.0.0.1:1'
        await deployment(other, origin, STAGE_EFFECTS_BUILD, STAGE_EFFECTS_CAPABILITY)
        const third = await target()
        await expect(deployment(third, origin, earlier.build, earlier.capability)).rejects.toThrow(
          /deployment_origin_bound_to_another_target/,
        )
        // The same target may hold both builds on its origin.
        await deployment(
          { target: earlier.target_id, context: earlier.context_id },
          earlier.origin,
          STAGE_EFFECTS_BUILD,
          STAGE_EFFECTS_CAPABILITY,
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a queued verification of an earlier run does not block the switch; the earlier runner then verifies it read-only',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        const stock = (await run(fixture, runId)).supported_effects!.find(
          (effect) => effect.kind === 'create_stock',
        )!
        await cutover.fence()
        const selected = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        assert.strictEqual((await run(fixture, runId)).dispatch_state, 'queued')
        assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [])
        // The earlier writer's own runner reaches it after the switch: it verifies in process,
        // starting no writer and sending nothing but reads.
        const claimRoot = await boundClaimRoot(fixture.db.pool, cutover.earlier.target_id)
        const writesBefore = (await fixture.fake.records()).filter((r) => r.method !== 'GET').length
        await dispatch(fixture, runId)
        assert.strictEqual((await run(fixture, runId)).dispatch_state, 'finished')
        assert.strictEqual(
          (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
          writesBefore,
        )
        assert.strictEqual(await writerClaimHeld(claimRoot!), false)
        assert.strictEqual(
          (await run(fixture, runId)).supported_effects!.find((e) => e.kind === 'create_stock')!
            .verification,
          'matches',
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a verify-only runner started before the switch refuses to start and leaves a queued write to the earlier runner',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        const verifier = { ...fixture.runnerConfig, verifyOnly: true as const }
        await expect(requireVerifyOnlySwitched(fixture.db.pool, verifier)).rejects.toThrow(
          /verification_only_runner_not_switched/,
        )
        await expect(dispatch(fixture, runId, verifier)).rejects.toThrow(
          /verification_only_runner_not_switched/,
        )
        assert.strictEqual((await run(fixture, runId)).dispatch_state, 'queued')
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        await cutover.fence()
        await cutover.switchDeployment()
        await requireVerifyOnlySwitched(fixture.db.pool, verifier)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a switch racing a runner that is starting a queued verification waits for it and sees it running',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        const stock = (await run(fixture, runId)).supported_effects!.find(
          (effect) => effect.kind === 'create_stock',
        )!
        await cutover.fence()
        const selected = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        // As the ordinary runner's claim: the dispatch row locked, then marked running.
        const runner = await fixture.db.pool.connect()
        try {
          await runner.query('BEGIN')
          const runnerPid = (await runner.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
          const latest = await runner.query(
            'SELECT id FROM manual_dispatch WHERE run_id=$1 ORDER BY sequence DESC LIMIT 1 FOR UPDATE',
            [runId],
          )
          const switching = cutover.switchDeployment()
          switching.catch(() => undefined)
          const deadline = Date.now() + 30000
          for (;;) {
            const waiting = await fixture.db.pool.query(
              'SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
              [runnerPid],
            )
            if (waiting.rows[0].n > 0) {
              break
            }
            assert.ok(Date.now() < deadline, 'the switch never waited for the runner')
            await new Promise((resolve) => setTimeout(resolve, 25))
          }
          await runner.query("UPDATE manual_dispatch SET state='running' WHERE id=$1", [
            latest.rows[0].id,
          ])
          await runner.query('COMMIT')
          assert.deepEqual(await blockers(switching), ['dispatch_active'])
        } finally {
          await runner.query('ROLLBACK').catch(() => undefined)
          runner.release()
        }
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a writer whose gate fails validation binds no claim location, so the right gate still can',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        const stray = join(fixture.gateRoot, 'witnesses', 'stray.txt')
        await writeFile(stray, 'not a witness', { mode: 0o600 })
        await expect(dispatch(fixture, runId)).rejects.toThrow()
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_target_claim'))
            .rows[0].n,
          0,
          'the rejected gate was not bound',
        )
        assert.strictEqual(
          (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
          0,
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a fresh writer can’t bind a claim location while another deployment of its target is retained',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        // As a /3 deployment from before 0065 leaves it: retained, its claim location unknown.
        await fixture.db.pool.query('INSERT INTO executor_retained_deployment VALUES($1)', [
          cutover.stage.id,
        ])
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        await expect(dispatch(fixture, runId)).rejects.toThrow()
        assert.strictEqual(
          (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
          0,
        )
        assert.strictEqual(await boundClaimRoot(fixture.db.pool, cutover.earlier.target_id), null)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a retained deployment’s writer never binds a claim location by writing; it waits for the trusted bind',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        await cutover.retain()
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        // As a replacement writer would: its gate holds the deployment's own activation, but an
        // older child may still hold the claim in another directory nobody recorded.
        await expect(dispatch(fixture, runId)).rejects.toThrow()
        assert.strictEqual(
          (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
          0,
          'nothing was sent',
        )
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_target_claim'))
            .rows[0].n,
          0,
          'no claim location was bound',
        )
        await bindManualClaimLocation(fixture.db.pool, {
          runnerConfigPath: fixture.runnerConfigPath,
          earlierWriterExited: true,
        })
        assert.strictEqual(
          await boundClaimRoot(fixture.db.pool, cutover.earlier.target_id),
          await realpath(fixture.gateRoot),
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'development setup binds its retained runner’s own gate, once, and leaves a new deployment to bind by writing',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const state = {
          version: 1,
          runnerConfig: fixture.runnerConfig,
          runnerConfigPath: fixture.runnerConfigPath,
        } as unknown as DevState
        assert.strictEqual(await bindRetainedRunner(fixture.db.pool, state), null)
        assert.strictEqual(await boundClaimRoot(fixture.db.pool, cutover.earlier.target_id), null)
        await cutover.retain()
        assert.strictEqual(await bindRetainedRunner(fixture.db.pool, state), null)
        assert.strictEqual(
          await boundClaimRoot(fixture.db.pool, cutover.earlier.target_id),
          await realpath(fixture.gateRoot),
        )
        assert.strictEqual(await bindRetainedRunner(fixture.db.pool, state), null, 'already bound')
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'the first bind needs confirmation that the earlier writer exited, and a claim held in its gate refutes it',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        await cutover.retain()
        const bind = (gateRoot: string, earlierWriterExited?: boolean) =>
          bindEarlierClaimLocation(fixture.db.pool, {
            runner: { deploymentId: cutover.earlier.id, gateRoot },
            ...(earlierWriterExited ? { earlierWriterExited } : {}),
          })
        // Even with nothing journalled, an earlier child may be about to write from another gate.
        await expect(bind(fixture.gateRoot)).rejects.toThrow(/earlier_writer_exit_unconfirmed/)
        const claim = await new ExternalGate(fixture.gateRoot).claim()
        try {
          await expect(bind(fixture.gateRoot, true)).rejects.toThrow(/earlier_writer_still_claimed/)
        } finally {
          await claim.releaseAfterReap()
        }
        await bind(fixture.gateRoot, true)
        // Once bound, the location is fixed: a copy elsewhere is refused, confirmed or not.
        const copied = join(fixture.root, 'copied-gate')
        await mkdir(join(copied, 'witnesses'), { recursive: true, mode: 0o700 })
        await writeFile(join(copied, 'activation.json'), await cutover.activation(), {
          mode: 0o600,
        })
        await expect(bind(copied, true)).rejects.toThrow(/writer_claim_location_mismatch/)
        await bind(fixture.gateRoot)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'the bind refuses a gate without the witness of every create the earlier writer sent',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        await cutover.retain()
        await bindManualClaimLocation(fixture.db.pool, {
          runnerConfigPath: fixture.runnerConfigPath,
          earlierWriterExited: true,
        })
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        const pending = await approved(
          fixture,
          await prepared(fixture, capture.batch, capture.b.id),
        )
        await cutover.fence()
        // A copy of the earlier activation elsewhere lacks the witness of the create it sent.
        const copied = join(fixture.root, 'copied-gate')
        await mkdir(join(copied, 'witnesses'), { recursive: true, mode: 0o700 })
        await writeFile(join(copied, 'activation.json'), await cutover.activation(), {
          mode: 0o600,
        })
        const config = join(fixture.root, 'copied-runner.json')
        await writeFile(config, JSON.stringify({ ...fixture.runnerConfig, gateRoot: copied }), {
          mode: 0o600,
        })
        await expect(
          bindManualClaimLocation(fixture.db.pool, {
            runnerConfigPath: config,
          }),
        ).rejects.toThrow(/earlier_gate_witness_missing/)
        await bindManualClaimLocation(fixture.db.pool, {
          runnerConfigPath: fixture.runnerConfigPath,
          earlierWriterExited: true,
        })
        // A create still awaiting its response has its witness and no result yet: it counts too.
        // The copy holds every witness written before it.
        const witnesses = join(fixture.gateRoot, 'witnesses')
        for (const name of await readdir(witnesses)) {
          await copyFile(join(witnesses, name), join(copied, 'witnesses', name))
        }
        await start(fixture, pending)
        await fixture.fake.fault('hold_response')
        const applying = dispatch(fixture, pending)
        applying.catch(() => undefined)
        const deadline = Date.now() + 30000
        while (
          (await fixture.fake.records()).filter((record) => record.method === 'POST').length < 2
        ) {
          assert.ok(Date.now() < deadline, 'the held create never arrived')
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        try {
          await expect(
            bindManualClaimLocation(fixture.db.pool, {
              runnerConfigPath: config,
            }),
            "the copy lacks the in-flight create's witness",
          ).rejects.toThrow(/earlier_gate_witness_missing/)
        } finally {
          await fixture.fake.fault('none')
          await applying.catch(() => undefined)
        }
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'the packaged upgrade step lets a deployment retained from before 0065 write again once its exit is confirmed',
    { timeout: 180000 },
    async () => {
      const fixture = await manualFixture({ records: true, retainedIpv6: true })
      try {
        const upgrade = (earlierWriterExited: boolean) =>
          upgradeRetainedApply(fixture.db.pool, {
            runnerConfigPath: fixture.runnerConfigPath,
            earlierWriterExited,
          })
        await expect(upgrade(false)).rejects.toThrow(/earlier_writer_exit_unconfirmed/)
        assert.strictEqual(await upgrade(true), 'bound')
        assert.strictEqual(
          await upgrade(false),
          'bound',
          'repeating it on the bound gate needs no confirmation',
        )
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'the switch refuses while it can’t see the bound claim location, rather than taking it for an empty one',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        await cutover.retain()
        await bindManualClaimLocation(fixture.db.pool, {
          runnerConfigPath: fixture.runnerConfigPath,
          earlierWriterExited: true,
        })
        await cutover.fence()
        // As a switch process without the gate mount sees it.
        const hidden = `${fixture.gateRoot}-unmounted`
        await rename(fixture.gateRoot, hidden)
        try {
          assert.deepEqual(
            await blockers(
              switchManualEffectsDeployment(fixture.db.pool, { cutoverId: cutover.cutoverId }),
            ),
            ['claim_location_unavailable'],
          )
        } finally {
          await rename(hidden, fixture.gateRoot)
        }
        assert.deepEqual(
          (await switchManualEffectsDeployment(fixture.db.pool, { cutoverId: cutover.cutoverId }))
            .retiredRunIds,
          [],
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'the switch refuses while the earlier claim location is unknown, until the earlier writer has exited and the trusted bind names its gate',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        await cutover.retain()
        const stageRoot = await stageGate(fixture, cutover)
        await cutover.fence()
        // As an earlier binary leaves it: a host claim held, no claim location registered.
        const claim = await new ExternalGate(fixture.gateRoot).claim()
        try {
          assert.deepEqual(
            await blockers(
              switchManualEffectsDeployment(fixture.db.pool, { cutoverId: cutover.cutoverId }),
            ),
            ['claim_location_unbound'],
          )
          // Only the earlier runner's own retained configuration names the claim location.
          const runnerConfig = async (name: string, change: Partial<ManualRunnerConfig>) => {
            const path = join(fixture.root, name)
            await writeFile(path, JSON.stringify({ ...fixture.runnerConfig, ...change }), {
              mode: 0o600,
            })
            return path
          }
          await expect(
            bindManualClaimLocation(fixture.db.pool, {
              runnerConfigPath: await runnerConfig('stage-runner.json', {
                deploymentId: cutover.stage.id,
                gateRoot: stageRoot,
              }),
            }),
            "another deployment's runner is not the earlier writer",
          ).rejects.toThrow(/earlier_runner_configuration_mismatch/)
          await expect(
            bindManualClaimLocation(fixture.db.pool, {
              runnerConfigPath: await runnerConfig('moved-runner.json', { gateRoot: stageRoot }),
            }),
            "a gate without the earlier deployment's own activation is not its claim location",
          ).rejects.toThrow(/earlier_gate_activation_mismatch/)
          await expect(
            bindManualClaimLocation(fixture.db.pool, {
              runnerConfigPath: fixture.runnerConfigPath,
              earlierWriterExited: true,
            }),
            'the held claim refutes the confirmation',
          ).rejects.toThrow(/earlier_writer_still_claimed/)
        } finally {
          await claim.releaseAfterReap()
        }
        await bindManualClaimLocation(fixture.db.pool, {
          runnerConfigPath: fixture.runnerConfigPath,
          earlierWriterExited: true,
        })
        assert.deepEqual(
          (await switchManualEffectsDeployment(fixture.db.pool, { cutoverId: cutover.cutoverId }))
            .retiredRunIds,
          [],
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    "a new deployment uses the canonical 127.0.0.1 origin, and a runner can't reach it through another spelling",
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const earlier = (
          await fixture.db.pool.query('SELECT * FROM executor_deployment WHERE id=$1', [
            fixture.runnerConfig.deploymentId,
          ])
        ).rows[0]
        const port = new URL(earlier.origin).port
        const ids = { target: randomUUID(), context: randomUUID() }
        await transaction(fixture.db.pool, async (client) => {
          await client.query(
            'INSERT INTO target(id,current_context_id,profile) VALUES ($1,$2,$3)',
            [ids.target, ids.context, 'owned-disposable'],
          )
          await client.query('INSERT INTO target_context VALUES ($1,$2,1,$3)', [
            ids.context,
            ids.target,
            Buffer.alloc(32),
          ])
        })
        // A runner's URL origin spells port 80 with no port, so `:80` is not canonical; nor is a port
        // beyond the range.
        for (const origin of [
          `http://[::1]:${port}`,
          `http://localhost:${port}`,
          'http://127.0.0.1:80',
          'http://127.0.0.1:70000',
        ]) {
          await expect(
            fixture.db.pool.query(
              'INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
              [
                randomUUID(),
                randomUUID(),
                ids.target,
                ids.context,
                origin,
                'other',
                STAGE_EFFECTS_BUILD,
                STAGE_EFFECTS_CAPABILITY,
              ],
            ),
            origin,
          ).rejects.toThrow(/deployment_origin_not_canonical/)
        }
        // Port 80's canonical spelling is the runner's own, and names the same listener as `:80`.
        await fixture.db.pool.query(
          'INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
          [
            randomUUID(),
            randomUUID(),
            ids.target,
            ids.context,
            'http://127.0.0.1',
            'other',
            STAGE_EFFECTS_BUILD,
            STAGE_EFFECTS_CAPABILITY,
          ],
        )
        const listeners = await fixture.db.pool.query(
          "SELECT executor_origin_listener('http://127.0.0.1') = executor_origin_listener('http://[::1]:80') AS same",
        )
        assert.strictEqual(listeners.rows[0].same, true)
        // A runner may not reach the canonical deployment through another spelling of its listener.
        const ipv6 = { ...fixture.runnerConfig.profile, origin: `http://[::1]:${port}` }
        assert.throws(
          () =>
            requireRunProfile(
              ipv6,
              {
                targetId: earlier.target_id,
                contextId: earlier.context_id,
                capability: fixture.runnerConfig.profile.effectsCapability!,
              },
              earlier.origin,
            ),
          /apply_profile_mismatch/,
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a listener stays with one target when two deployments on it are inserted concurrently under a repeatable-read snapshot',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      const second = await fixture.db.pool.connect()
      try {
        const earlier = (
          await fixture.db.pool.query('SELECT * FROM executor_deployment WHERE id=$1', [
            fixture.runnerConfig.deploymentId,
          ])
        ).rows[0]
        const targets = [randomUUID(), randomUUID()].map((target) => ({
          target,
          context: randomUUID(),
        }))
        for (const ids of targets) {
          await transaction(fixture.db.pool, async (client) => {
            await client.query(
              'INSERT INTO target(id,current_context_id,profile) VALUES ($1,$2,$3)',
              [ids.target, ids.context, 'owned-disposable'],
            )
            await client.query('INSERT INTO target_context VALUES ($1,$2,1,$3)', [
              ids.context,
              ids.target,
              Buffer.alloc(32),
            ])
          })
        }
        const origin = 'http://127.0.0.1:9'
        // The second transaction's snapshot predates the first insert's commit.
        await second.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
        await second.query('SELECT 1 FROM executor_deployment LIMIT 1')
        await fixture.db.pool.query(
          'INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
          [
            randomUUID(),
            randomUUID(),
            targets[0].target,
            targets[0].context,
            origin,
            'other',
            earlier.build,
            earlier.capability,
          ],
        )
        await expect(
          second.query('INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
            randomUUID(),
            randomUUID(),
            targets[1].target,
            targets[1].context,
            origin,
            'other',
            STAGE_EFFECTS_BUILD,
            STAGE_EFFECTS_CAPABILITY,
          ]),
        ).rejects.toThrow()
        await second.query('ROLLBACK')
        const owners = await fixture.db.pool.query(
          'SELECT DISTINCT target_id FROM executor_deployment WHERE origin=$1',
          [origin],
        )
        assert.deepEqual(owners.rows, [{ target_id: targets[0].target }])
      } finally {
        await second.query('ROLLBACK').catch(() => undefined)
        second.release()
        await fixture.dispose()
      }
    },
  )

  /** A `/3` plan for lot A of a seeded batch on the cutover's `/3` deployment, as preparation builds. */
  async function stageReservation(
    fixture: Awaited<ReturnType<typeof manualFixture>>,
    cutover: Awaited<ReturnType<typeof cutoverFixture>>,
    capture: Awaited<ReturnType<Awaited<ReturnType<typeof manualFixture>>['seedCapture']>>,
  ) {
    const source = (
      await fixture.db.pool.query<{ source_id: string; original_key: string }>(
        `SELECT s.source_id,s.original_key FROM executor_source s
       JOIN capture_batch b ON b.source_id=s.source_id WHERE b.id=$1`,
        [capture.batch.id],
      )
    ).rows[0]
    const built = buildStageEffectsPlan({
      deploymentId: cutover.stage.id,
      targetId: cutover.earlier.target_id,
      contextId: cutover.earlier.context_id,
      epoch: cutover.stage.epoch,
      continuity: cutover.earlier.continuity,
      sourceId: source.source_id,
      originalSourceKey: source.original_key,
      mediaConfigured: false,
      mediaInputsDigest: 'e'.repeat(64),
      parts: [],
      partAttachments: [],
      locations: [],
      companies: [],
      operations: [
        {
          operationKey: capture.a.id,
          contributionKey: capture.a.contribution_key,
          part: '144',
          partOperationKey: null,
          location: '43',
          locationOperationKey: null,
          quantity: '17',
          barcode: contributionBarcode(source.original_key, capture.a.contribution_key),
        },
      ],
      evidence: [],
      attachments: [],
      partImages: [],
      gapsFills: [],
    })
    const reservation = {
      approvalId: randomUUID(),
      preparationId: randomUUID(),
      runId: randomUUID(),
      commandId: randomUUID(),
      actorId: fixture.identity.actor,
      bytes: built.bytes,
      digest: built.digest,
    }
    return () => transaction(fixture.db.pool, (client) => reserveApprovedStock(client, reservation))
  }

  test(
    'a /3 plan is refused at preparation and reservation until the switch is recorded, and replays after it',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const reserve = await stageReservation(fixture, cutover, capture)
        await expect(reserve(), 'no cutover recorded').rejects.toThrow(/cutover_not_switched/)
        // Preparation configured with the /3 deployment reports it rather than preparing.
        const scope = {
          expected_batch_revision: capture.batch.revision,
          selected_lot_ids: [capture.a.id],
        }
        const reviewed = await fixture.http(`/batches/${capture.batch.id}/reviews`, scope)
        assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
        const earlierDeploymentId = fixture.config.deploymentId
        fixture.config.deploymentId = cutover.stage.id
        try {
          const again = await fixture.http(`/batches/${capture.batch.id}/reviews`, scope)
          assert.strictEqual(again.status, 409, JSON.stringify(again.value))
          assert.strictEqual(again.value.code, 'effects_cutover_pending')
          const result = await fixture.http(`/batches/${capture.batch.id}/preparations`, scope)
          assert.strictEqual(result.value.status, 'blocked', JSON.stringify(result.value))
          assert.ok(
            (result.value.issues as { code: string }[]).some(
              (item) => item.code === 'effects_cutover_pending',
            ),
            JSON.stringify(result.value.issues),
          )
        } finally {
          fixture.config.deploymentId = earlierDeploymentId
        }
        await cutover.fence()
        await expect(reserve(), 'fenced, not switched').rejects.toThrow(/cutover_not_switched/)
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_run')).rows[0].n,
          0,
        )
        await cutover.switchDeployment()
        const reserved = await reserve()
        assert.deepEqual(await reserve(), reserved, 'a committed approval replays')
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'an approval waiting on the target lock held by the fence is refused once the fence commits',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const preview = await prepared(fixture, capture.batch, capture.a.id)
        const fencing = await fixture.db.pool.connect()
        try {
          await fencing.query('BEGIN')
          const fencePid = (await fencing.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
          await fenceEffectsCutover(fencing, {
            cutoverId: cutover.cutoverId,
            targetId: cutover.earlier.target_id,
            deploymentId: cutover.stage.id,
            actorId: fixture.identity.actor,
          })
          const approving = fixture.http(
            `/preparations/${preview.id}/approvals`,
            approval(preview),
            randomUUID(),
          )
          approving.catch(() => undefined)
          const deadline = Date.now() + 30000
          for (;;) {
            const waiting = await fixture.db.pool.query(
              'SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
              [fencePid],
            )
            if (waiting.rows[0].n > 0) {
              break
            }
            assert.ok(Date.now() < deadline, 'the approval never waited on the fence')
            await new Promise((resolve) => setTimeout(resolve, 25))
          }
          await fencing.query('COMMIT')
          const refused = await approving
          assert.strictEqual(refused.status, 409, JSON.stringify(refused.value))
          assert.strictEqual(refused.value.code, 'earlier_build_fenced')
        } finally {
          await fencing.query('ROLLBACK').catch(() => undefined)
          fencing.release()
        }
        assert.strictEqual(
          (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_run')).rows[0].n,
          0,
          'no run was reserved',
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a pending attachment repair alone blocks the switch; the earlier runner repairs only the attachment',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture({ records: true, media: true })
      try {
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        await stockAttachment(fixture, capture.batch, capture.a.id)
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        await fixture.fake.fault('attachment_no_effect')
        await dispatch(fixture, runId).catch(() => undefined)
        await fixture.fake.fault('none')
        const incomplete = await run(fixture, runId)
        const stock = incomplete.supported_effects!.find(
          (effect) => effect.kind === 'create_stock',
        )!
        assert.strictEqual(stock.certainty, 'confirmed')
        assert.strictEqual(incomplete.attachments![0].certainty, 'none')
        assert.strictEqual(incomplete.attachments![0].recovery_action, 'repair_attachment')
        await cutover.fence()
        assert.deepEqual(await blockers(cutover.switchDeployment()), ['write_recovery_offered'])
        const stockPosts = async () =>
          (await fixture.fake.records()).filter(
            (record) => record.method === 'POST' && record.path === '/api/stock/',
          ).length
        assert.strictEqual(await stockPosts(), 1)
        const repair = await recover(fixture, runId, {
          attachment_keys: [incomplete.attachments![0].artifact_key],
        })
        assert.strictEqual(repair.status, 200, JSON.stringify(repair.value))
        await dispatch(fixture, runId)
        const repaired = await run(fixture, runId)
        assert.strictEqual(repaired.attachments![0].certainty, 'confirmed')
        assert.strictEqual(await stockPosts(), 1, 'no second stock POST')
        assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a deployment retained before 0065 on another loopback spelling keeps its origin from another target',
    { timeout: 120000 },
    async () => {
      const db = await isolatedDatabase({ migrate: false })
      try {
        await migrateBefore(db.pool, '0065_effects_cutover.sql')
        const port = 47123
        async function target() {
          const ids = { target: randomUUID(), context: randomUUID() }
          await transaction(db.pool, async (client) => {
            await client.query(
              'INSERT INTO target(id,current_context_id,profile) VALUES ($1,$2,$3)',
              [ids.target, ids.context, 'owned-disposable'],
            )
            await client.query('INSERT INTO target_context VALUES ($1,$2,1,$3)', [
              ids.context,
              ids.target,
              Buffer.alloc(32),
            ])
          })
          return ids
        }
        async function deployment(
          ids: { target: string; context: string },
          origin: string,
          build: string,
          capability: string,
        ) {
          return db.pool.query('INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
            randomUUID(),
            randomUUID(),
            ids.target,
            ids.context,
            origin,
            'retained',
            build,
            capability,
          ])
        }
        const ipv6 = await target()
        const named = await target()
        await deployment(ipv6, `http://[::1]:${port}`, 'bench-effects/2', 'owned-fake-effects/2')
        await deployment(
          named,
          `http://localhost:${port + 1}`,
          'bench-effects/2',
          'owned-fake-effects/2',
        )
        await migrate(db.pool)
        const other = await target()
        for (const listener of [port, port + 1]) {
          await expect(
            deployment(
              other,
              `http://127.0.0.1:${listener}`,
              STAGE_EFFECTS_BUILD,
              STAGE_EFFECTS_CAPABILITY,
            ),
            String(listener),
          ).rejects.toThrow(/deployment_origin_bound_to_another_target/)
        }
        // The retained targets themselves may add /3 on the canonical spelling, and a free port is free.
        await deployment(
          ipv6,
          `http://127.0.0.1:${port}`,
          STAGE_EFFECTS_BUILD,
          STAGE_EFFECTS_CAPABILITY,
        )
        await deployment(
          other,
          `http://127.0.0.1:${port + 2}`,
          STAGE_EFFECTS_BUILD,
          STAGE_EFFECTS_CAPABILITY,
        )
      } finally {
        await db.dispose()
      }
    },
  )

  test(
    '0065 refuses, changing nothing, a database where two targets already share one listener',
    { timeout: 120000 },
    async () => {
      const db = await isolatedDatabase({ migrate: false })
      try {
        await migrateBefore(db.pool, '0065_effects_cutover.sql')
        const port = 47123
        async function target() {
          const ids = { target: randomUUID(), context: randomUUID() }
          await transaction(db.pool, async (client) => {
            await client.query(
              'INSERT INTO target(id,current_context_id,profile) VALUES ($1,$2,$3)',
              [ids.target, ids.context, 'owned-disposable'],
            )
            await client.query('INSERT INTO target_context VALUES ($1,$2,1,$3)', [
              ids.context,
              ids.target,
              Buffer.alloc(32),
            ])
          })
          return ids
        }
        async function deployment(
          ids: { target: string; context: string },
          origin: string,
          build: string,
          capability: string,
        ) {
          return db.pool.query('INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
            randomUUID(),
            randomUUID(),
            ids.target,
            ids.context,
            origin,
            'retained',
            build,
            capability,
          ])
        }
        // Two targets already sharing one listener under different spellings: 0065 refuses to
        // choose between them and changes nothing.
        const sharedIpv4 = await target()
        const sharedIpv6 = await target()
        await deployment(
          sharedIpv4,
          `http://127.0.0.1:${port + 2}`,
          'bench-effects/2',
          'owned-fake-effects/2',
        )
        const shared = await deployment(
          sharedIpv6,
          `http://[::1]:${port + 2}`,
          'bench-effects/2',
          'owned-fake-effects/2',
        )
        await expect(migrate(db.pool)).rejects.toThrow(/retained_listener_shared_by_targets/)
        assert.strictEqual(
          (
            await db.pool.query(
              "SELECT count(*)::int AS n FROM schema_migration WHERE name='0065_effects_cutover.sql'",
            )
          ).rows[0].n,
          0,
        )
        assert.strictEqual(shared.rowCount, 1)
      } finally {
        await db.dispose()
      }
    },
  )

  test(
    'a /2 deployment retained at [::1] from before 0065 drains on its own runner, then switches and verifies read-only',
    { timeout: 180000 },
    async () => {
      const fixture = await manualFixture({ records: true, retainedIpv6: true })
      try {
        assert.match(fixture.runnerConfig.profile.origin, /^http:\/\/\[::1\]:/)
        const cutover = await cutoverFixture(fixture)
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await cutover.fence()
        assert.deepEqual(await blockers(cutover.switchDeployment()), ['queued'])
        await start(fixture, runId)
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        const stock = (await run(fixture, runId)).supported_effects!.find(
          (effect) => effect.kind === 'create_stock',
        )!
        assert.strictEqual(stock.certainty, 'confirmed')
        assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [])
        await cutover.provisionStage()
        const writes = (await fixture.fake.records()).filter((r) => r.method !== 'GET').length
        const selected = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        await dispatch(fixture, runId, { ...fixture.runnerConfig, verifyOnly: true })
        assert.strictEqual(
          (await run(fixture, runId)).supported_effects!.find((e) => e.kind === 'create_stock')!
            .verification,
          'matches',
        )
        assert.strictEqual(
          (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
          writes,
        )
      } finally {
        await fixture.dispose()
      }
    },
  )
})
