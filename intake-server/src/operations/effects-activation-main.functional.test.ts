import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { ownedResources } from '@invimport/test-kit/owned'
import { provisionStageRunnerConnections } from '#/dev/connection-limit.ts'
import { until } from '@invimport/test-kit/io'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import type { EffectsActivation } from '#/operations/effects-activation.service.ts'
import { manualProcess } from '#test/support/manual-process.ts'
import { approved, prepared, recover, run, start } from '#test/support/effects-cutover.ts'

useSystemClock()

describe('effects-activation', () => {
  test(
    'the earlier runner verifies its run while the stage writer serves the activated deployment',
    { timeout: 240000 },
    async (t) => {
      const fixture = await manualProcess(undefined, { records: true }, ownedResources(t))
      await fixture.startWeb()
      await fixture.startRunner()
      const capture = await fixture.seedCapture()
      const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
      await start(fixture, runId)
      const settled = await until(
        'run settled complete',
        () => run(fixture, runId),
        (value) => value.state === 'settled_complete' && value.dispatch_state === 'finished',
        { timeoutMs: 60_000 },
      )
      await fixture.stopRunner()

      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          '--import',
          'tsx',
          'src/operations/effects-activation-main.ts',
          `--runner-config=${fixture.runnerConfigPath}`,
          `--actor=${fixture.identity.actor}`,
        ],
        {
          cwd: fileURLToPath(new URL('../../', import.meta.url)),
          env: {
            PATH: process.env.PATH,
            INTAKE_OP_DATABASE_URL: fixture.db.url,
            INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4',
            INTAKE_VM_AGENT_DRAIN: 'false',
          },
        },
      )
      const result: EffectsActivation & { event: string } = JSON.parse(stdout)
      assert.strictEqual(result.event, 'effects_activation_complete')
      assert.strictEqual(result.outcome, 'activated')
      const paths = { stage: result.stageRunnerConfigPath, verify: result.verifyRunnerConfigPath }

      await provisionStageRunnerConnections(fixture.db.pool, fixture.runnerConfig)
      await fixture.startRunner(paths.verify)
      const verify = fixture.runnerChild!
      await fixture.startRunner(paths.stage)
      const writes = (await fixture.fake.records()).filter((r) => r.method !== 'GET').length
      const stock = settled.supported_effects!.find((effect) => effect.kind === 'create_stock')!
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
      assert.strictEqual(verify.exitCode, null)
      assert.strictEqual(fixture.runnerChild!.exitCode, null)
    },
  )
})
