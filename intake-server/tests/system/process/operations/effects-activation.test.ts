import { test } from 'node:test'
import assert from 'node:assert/strict'
import { until } from '@invimport/test-kit/io'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import type { EffectsActivation } from '#/operations/effects-activation.ts'
import { manualProcess } from '../../../support/manual-process.ts'
import { approved, prepared, recover, run, start } from '../../../support/effects-cutover.ts'

test(
  'after the command, the real runner serves the earlier run verify-only from the configuration it wrote, and the /3 runner starts from its own',
  { timeout: 240000 },
  async () => {
    const fixture = await manualProcess(undefined, { records: true })
    try {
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
          cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
          env: {
            PATH: process.env.PATH,
            INTAKE_OP_DATABASE_URL: fixture.db.url,
            INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4',
            INTAKE_VM_AGENT_DRAIN: 'false',
          },
        },
      )
      const result: EffectsActivation & { event: string } = JSON.parse(stdout)
      assert.equal(result.event, 'effects_activation_complete')
      assert.equal(result.outcome, 'activated')
      const paths = { stage: result.stageRunnerConfigPath, verify: result.verifyRunnerConfigPath }

      await fixture.startRunner(paths.verify)
      const writes = (await fixture.fake.records()).filter((r) => r.method !== 'GET').length
      const stock = settled.supported_effects!.find((effect) => effect.kind === 'create_stock')!
      const selected = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
      assert.equal(selected.status, 200, JSON.stringify(selected.value))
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
      assert.equal(verified.state, 'settled_complete')
      assert.equal(
        (await fixture.fake.records()).filter((r) => r.method !== 'GET').length,
        writes,
        'the verify-only runner sends only reads',
      )
      await fixture.stopRunner()
      // The /3 writer's configuration passes the runner's own checks at start.
      await fixture.startRunner(paths.stage)
    } finally {
      await fixture.dispose()
    }
  },
)
