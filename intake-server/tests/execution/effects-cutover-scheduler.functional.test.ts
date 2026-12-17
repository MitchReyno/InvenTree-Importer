import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { until } from '@invimport/test-kit/io'
import { ExternalGate, WriterConnection } from '#/execution/ownership.service.ts'
import { bindManualClaimLocation } from '#/review/cutover.service.ts'
import { manualProcess } from '#test/support/manual-process.ts'
import {
  approved,
  cutoverFixture,
  prepared,
  recover,
  run,
  start,
} from '#test/support/effects-cutover.ts'

useSystemClock()

describe('effects-cutover-scheduler', () => {
  async function drainSwitchAndVerify(options: { retainedIpv6?: boolean }) {
    const fixture = await manualProcess(undefined, { records: true, ...options })
    try {
      await fixture.startWeb()
      await fixture.startRunner()
      const cutover = await cutoverFixture(fixture)
      if (options.retainedIpv6) {
        // A deployment from before 0065 writes only once the trusted bind has named its own gate.
        await bindManualClaimLocation(fixture.db.pool, {
          runnerConfigPath: fixture.runnerConfigPath,
          earlierWriterExited: true,
        })
      }
      const capture = await fixture.seedCapture()
      const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
      await cutover.fence()
      await start(fixture, runId)
      const settled = await until(
        'run settled complete',
        () => run(fixture, runId),
        (value) => value.state === 'settled_complete' && value.dispatch_state === 'finished',
        { timeoutMs: 60_000 },
      )
      const stock = settled.supported_effects!.find((effect) => effect.kind === 'create_stock')!
      assert.strictEqual(stock.recovery_action, 'verify_effect')
      await fixture.stopRunner()
      assert.deepEqual((await cutover.switchDeployment()).retiredRunIds, [])
      await cutover.provisionStage()

      const gate = new ExternalGate(fixture.gateRoot)
      const claim = await gate.claim()
      const writer = new WriterConnection(fixture.apply.url)
      await writer.acquire(cutover.stage.id)
      const owner = await readFile(join(fixture.gateRoot, 'writer', 'owner'), 'utf8')
      try {
        // The earlier deployment's runner restarts verify-only, for its retained build.
        await writeFile(
          fixture.runnerConfigPath,
          JSON.stringify({ ...fixture.runnerConfig, verifyOnly: true }),
          { mode: 0o600 },
        )
        await fixture.startRunner()
        const writes = (await fixture.fake.records()).filter((r) => r.method !== 'GET').length
        const selected = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        const verified = await until(
          'stock effect verified as matching',
          () => run(fixture, runId),
          (value) =>
            value.dispatch_state === 'finished' &&
            value.supported_effects!.some(
              (effect) => effect.kind === 'create_stock' && effect.verification === 'matches',
            ),
          { timeoutMs: 60_000 },
        )
        assert.strictEqual(verified.state, 'settled_complete')
        assert.strictEqual(
          (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
          writes,
          'the verify-only runner sends only reads',
        )
        assert.strictEqual(await readFile(join(fixture.gateRoot, 'writer', 'owner'), 'utf8'), owner)
        await writer.check()
      } finally {
        await writer.close()
        await claim.releaseAfterReap()
      }
    } finally {
      await fixture.dispose()
    }
  }

  test(
    'a fenced /2 command settles through the real scheduler on its own runner; after the switch a verify-only runner checks it beside the /3 writer',
    { timeout: 180000 },
    () => drainSwitchAndVerify({}),
  )

  test(
    'a /2 deployment retained at [::1] from before 0065 drains and verifies through its own real runner',
    { timeout: 180000 },
    () => drainSwitchAndVerify({ retainedIpv6: true }),
  )
})
