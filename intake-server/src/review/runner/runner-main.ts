import '#/time/install.ts'
import { database } from '#/db/database.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import { failureRun, keyedFailureRun } from '#/events/failure-run.ts'
import { writeMarker } from '#/events/interface-lines.ts'
import { bindDesignatedProfile } from '#/execution/designation.service.ts'
import { lockExclusiveProcess } from '#/workers/process-lock.service.ts'
import { dispatchLoop } from './dispatch-loop.ts'
import { recordFilesPasses } from './record-files-pass.service.ts'
import { readRunnerConfig, runnerBuild, runnerReadyLine } from './runner-config.ts'
import { runnerLifecycle } from './runner-lifecycle.ts'
import { applyRunner, RunnerLockLostError } from './runner-lock.ts'
import { runnerSteps } from './runner-steps.service.ts'
import { settleRevokedDispatches } from './runner.service.ts'
import { writerTurns } from './writer-turns.ts'

/** How often cancelled runs and due provenance files are looked for. */
const PASS_MS = 500

/** Explicit process entry point. The web process never imports this module. */
async function main() {
  const path = process.env.INTAKE_RUNNER_CONFIG
  if (!path) {
    throw new Error('manual_runner_configuration_required')
  }
  const configured = await readRunnerConfig(path)
  runnerBuild(configured)
  const db = database(configured.runnerDatabaseUrl)
  const { owner, fence } = await lockExclusiveProcess(
    db.pool,
    applyRunner(configured.deploymentId),
  ).catch(async (error: unknown) => {
    await db.close()
    throw error
  })
  const lifecycle = runnerLifecycle()

  const lockLost = (cause?: Error) => lifecycle.fail(new RunnerLockLostError(cause))

  const lockEnded = () => lockLost()

  owner.on('error', lockLost)
  owner.on('end', lockEnded)
  // Kept for every signal: a repeat while draining must not kill the runner before its apply child
  // has stopped.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      lifecycle.stop()
    })
  }
  try {
    // A designated profile writes only once it names its deployment's designation exactly.
    const config = {
      ...configured,
      profile: await bindDesignatedProfile(db.pool, configured.deploymentId, configured.profile),
    }
    const turns = writerTurns()
    const recordFiles = recordFilesPasses(turns, lifecycle, {
      pool: db.pool,
      config,
      stopping: lifecycle.stopping,
      fence,
      halt: lifecycle.halt,
    })
    const checkWriter = recordFiles.checkForDispatch
    const steps = runnerSteps({ pool: db.pool, config, fence, turns, lifecycle, checkWriter })
    let filesMayStart = false
    void lifecycle
      .track(() =>
        dispatchLoop(steps, lifecycle, () => {
          filesMayStart = true
        }),
      )
      .catch(lifecycle.fail)
    const revocationPasses = failureRun({
      failed: 'manual_revocation_pass_failed',
      recovered: 'manual_revocation_pass_recovered',
    })
    const revocations = keyedFailureRun({
      failed: 'manual_revoked_dispatch_settle_failed',
      recovered: 'manual_revoked_dispatch_settle_recovered',
    })
    writeMarker('stdout', runnerReadyLine(config.profile))
    while (!lifecycle.stopping()) {
      // Beside the dispatch loop, which a waiting dispatch may hold.
      try {
        await settleRevokedDispatches(db.pool, config, revocations)
        revocationPasses.succeeded()
      } catch (error) {
        revocationPasses.failed({ error })
      }
      if (filesMayStart) {
        recordFiles.next()
      }
      await lifecycle.pause(PASS_MS)
    }
    await lifecycle.settled()
  } finally {
    lifecycle.stop()
    owner.off('end', lockEnded)
    owner.release(true)
    await db.close()
  }
}

runEntrypoint('runner', main, () =>
  writeMarker(
    'stderr',
    'Manual runner stopped; inspect retained original-run authority before recovery.',
  ),
)
