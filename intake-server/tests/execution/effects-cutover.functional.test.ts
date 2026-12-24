import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CutoverBlockedError } from '#/execution/cutover.service.ts'
import { loadRun } from '#/execution/authority.service.ts'
import { ExternalGate } from '#/execution/ownership.service.ts'
import { STAGE_EFFECTS_BUILD, STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { bindManualClaimLocation, switchManualEffectsDeployment } from '#/review/cutover.service.ts'
import { manualFixture } from '#test/support/manual.ts'
import {
  approved,
  cutoverFixture,
  dispatch,
  prepared,
  run,
  stageGate,
  start,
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
})
