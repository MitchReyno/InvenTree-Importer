import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { CutoverBlockedError, requireCutoverWriter } from '#/execution/cutover.ts'
import { transaction } from '#/db/database.ts'
import { loadRun } from '#/execution/authority.ts'
import { selectSupportedRecovery } from '#/execution/effects/effects-recovery.ts'
import { ExternalGate, WriterConnection } from '#/execution/ownership.ts'
import { verifyEarlierRun, readOnlyTransport } from '#/execution/verification-entry.ts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { manualFixture } from '../support/manual.ts'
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
} from '../support/effects-cutover.ts'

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
      const raced = await fixture.http(`/preparations/${b.id}/approvals`, approval(b), randomUUID())
      assert.equal(raced.status, 409, JSON.stringify(raced.value))
      assert.equal(raced.value.code, 'earlier_build_fenced')
      assert.equal(
        (await fixture.db.pool.query('SELECT count(*)::int AS n FROM executor_run')).rows[0].n,
        1,
        'the racing approval reserved nothing',
      )
      assert.deepEqual(await blockers(cutover.switchDeployment()), ['queued'])
      await start(fixture, queued)
      assert.equal((await dispatch(fixture, queued)).state, 'settled_complete')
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
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.value))
      const current = await run(fixture, runId)
      assert.equal(current.state, 'settled_incomplete')
      const resume = current.supported_effects!.find((effect) => effect.kind === 'create_stock')!
      assert.equal(resume.recovery_action, 'resume_effect')
      await cutover.fence()
      assert.deepEqual(await blockers(cutover.switchDeployment()), ['write_recovery_offered'])
      const recovered = await recover(fixture, runId, { effect_keys: [resume.operation_key] })
      assert.equal(recovered.status, 200, JSON.stringify(recovered.value))
      assert.deepEqual(await blockers(cutover.switchDeployment()), ['dispatch_active'])
      assert.equal((await dispatch(fixture, runId)).state, 'settled_complete')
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
      const several = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
      await start(fixture, several)
      await fixture.fake.fault('stock_multiple')
      await dispatch(fixture, several).catch(() => undefined)
      await fixture.fake.fault('none')
      assert.equal((await run(fixture, several)).state, 'recovery_required')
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
      assert.equal(current.state, 'recovery_required')
      const stock = current.supported_effects!.find((effect) => effect.kind === 'create_stock')!
      assert.equal(stock.recovery_action, 'verify_effect')
      await cutover.fence()
      assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [])
    } finally {
      await single.dispose()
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
      assert.equal(before.state, 'recovery_required')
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
      assert.equal(after.state, 'recovery_required', 'the journal is unchanged')
      assert.deepEqual(after.supported_effects, before.supported_effects)
      const again = await fixture.http(`/batches/${capture.batch.id}/reviews`, {
        expected_batch_revision: capture.batch.revision,
        selected_lot_ids: [capture.a.id],
      })
      assert.equal(again.status, 409, 'the contribution history still blocks the lot')
      assert.equal(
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
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.value))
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
      assert.equal((await applying).state, 'settled_complete')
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
      assert.equal((await dispatch(fixture, runId)).state, 'settled_complete')
      const completed = await run(fixture, runId)
      const stock = completed.supported_effects!.find((effect) => effect.kind === 'create_stock')!
      assert.equal(stock.recovery_action, 'verify_effect')
      assert.equal(completed.attachments![0].recovery_action, 'verify_attachment')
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
        const writesBefore = (await fixture.fake.records()).filter((r) => r.method !== 'GET').length
        const effect = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
        assert.equal(effect.status, 200, JSON.stringify(effect.value))
        await dispatch(fixture, runId, verifyOnly)
        const attachment = await recover(fixture, runId, {
          attachment_keys: [completed.attachments![0].artifact_key],
        })
        assert.equal(attachment.status, 200, JSON.stringify(attachment.value))
        await dispatch(fixture, runId, verifyOnly)
        const verified = await run(fixture, runId)
        assert.equal(
          verified.supported_effects!.find((item) => item.kind === 'create_stock')!.verification,
          'matches',
        )
        assert.equal(verified.attachments![0].verification, 'matches')
        assert.equal(
          (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
          writesBefore,
          'verification sends only reads',
        )
        assert.equal(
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
        assert.equal(fenced.rows[0].n, 0)
        await assert.rejects(
          verifyEarlierRun(
            {
              pool: fixture.apply.pool,
              profile: fixture.runnerConfig.profile,
              stopped: () => false,
            },
            runId,
            [randomUUID()],
          ),
          /verification_only_required/,
        )
        const facade = readOnlyTransport(inventoryTransport(fixture.runnerConfig.profile))
        await assert.rejects(
          facade.sendStock(fixture.runnerConfig.profile, '{}'),
          /verification_is_read_only/,
        )
        assert.equal(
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
      await assert.rejects(
        transaction(fixture.db.pool, (client) =>
          selectSupportedRecovery(
            client,
            runId,
            stock.operation_key,
            fixture.identity.actor,
            'resume_effect',
          ),
        ),
        /earlier_build_fenced/,
      )
      const plan = (await loadRun(fixture.db.pool, runId)).plan
      await assert.rejects(
        new ExternalGate(fixture.gateRoot).check(fixture.db.pool, plan),
        /external_epoch_mismatch/,
        'the earlier activation is revoked',
      )
      await assert.rejects(requireCutoverWriter(fixture.db.pool, plan), /earlier_build_fenced/)
      const verified = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
      assert.equal(verified.status, 200, JSON.stringify(verified.value))
      await dispatch(fixture, runId, { ...fixture.runnerConfig, verifyOnly: true })
      assert.equal(
        (await run(fixture, runId)).supported_effects!.find((e) => e.kind === 'create_stock')!
          .verification,
        'matches',
      )
    } finally {
      await fixture.dispose()
    }
  },
)
