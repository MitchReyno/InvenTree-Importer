import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { activateEffectsDeployment } from '#/operations/effects-activation.ts'
import { manualProcess, until } from '../support/manual-process.ts'
import { approved, prepared, recover, run, start } from '../support/effects-cutover.ts'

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
        () => run(fixture, runId),
        (value) => value.state === 'settled_complete' && value.dispatch_state === 'finished',
        60000,
      )
      await fixture.stopRunner()

      const paths = {
        stage: join(fixture.root, 'runner-effects-3.json'),
        verify: join(fixture.root, 'runner-verify.json'),
      }
      const result = await activateEffectsDeployment(
        fixture.db.pool,
        {
          runnerConfigPath: fixture.runnerConfigPath,
          stageRunnerConfigPath: paths.stage,
          verifyRunnerConfigPath: paths.verify,
          actorId: fixture.identity.actor,
        },
        { enabled: true },
      )
      assert.equal(result.outcome, 'activated')

      await fixture.startRunner(paths.verify)
      const writes = (await fixture.fake.records()).filter((r) => r.method !== 'GET').length
      const stock = settled.supported_effects!.find((effect) => effect.kind === 'create_stock')!
      const selected = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
      assert.equal(selected.status, 200, JSON.stringify(selected.value))
      const verified = await until(
        () => run(fixture, runId),
        (value) =>
          value.dispatch_state === 'finished' &&
          value.supported_effects!.some(
            (effect) => effect.kind === 'create_stock' && effect.verification === 'matches',
          ),
        60000,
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
