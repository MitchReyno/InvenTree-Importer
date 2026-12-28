import '#/time/install.ts'
import { sleep } from '#/time/clock.ts'
import { DISPATCH_QUEUE } from '#/review/recovery-command.ts'
import { DESIGNATED_EFFECTS_BUILD, effectsBuildFor } from '#/execution/effects/effects-plan.ts'
import { bindDesignatedProfile } from '#/execution/designation.service.ts'
import { DBOS, DBOSClient } from '@dbos-inc/dbos-sdk'
import { database } from '#/db/database.ts'
import { MEDIA_EXECUTOR_BUILD, MEDIA_CAPABILITY } from '#/execution/media-plan.ts'
import { EXECUTOR_BUILD } from '#/execution/plan.ts'
import { requireHandlerVersion } from '#/workers/delivery.service.ts'
import {
  attemptManualDispatch,
  dispatchManualCommands,
  settleRevokedDispatches,
  type ManualRunnerConfig,
} from './runner.service.ts'
import { dispatchWaits, durableDispatch, exitOnceStopped } from './dispatch-wait.ts'
import { recordFilesPasses } from './record-files-pass.service.ts'
import { writerTurns } from './writer-turns.ts'
import { drainRunner, runnerLifecycle } from './runner-lifecycle.ts'
import { failureRun, keyedFailureRun } from '#/events/failure-run.ts'
import { readRunnerConfig, runnerReadyLine } from './runner-config.ts'
import { requireVerifyOnlySwitched } from '#/review/cutover.service.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import { writeMarker } from '#/events/interface-lines.ts'

/**
 * DBOS's recovery limit for one dispatch's workflow. A dispatch may wait for its writer across
 * many runner restarts, and a recovered attempt only inspects a dispatch already claimed, so the
 * default of 100 would strand a long wait without protecting anything.
 */
const DISPATCH_RECOVERY_ATTEMPTS = 1_000_000

/** A runner serves one build: a designated server's, its effects version's, else media or stock. */
function runnerBuild(config: ManualRunnerConfig) {
  if (config.profile.kind === 'designated-inventree') {
    return DESIGNATED_EFFECTS_BUILD
  }
  const effectsBuild = effectsBuildFor(config.profile.effectsCapability)
  if (effectsBuild) {
    return effectsBuild
  }
  return config.profile.attachmentCapability === MEDIA_CAPABILITY
    ? MEDIA_EXECUTOR_BUILD
    : EXECUTOR_BUILD
}

/** Explicit process entry point. The web process never imports this module. */
async function main() {
  const path = process.env.INTAKE_RUNNER_CONFIG
  if (!path) {
    throw new Error('manual_runner_configuration_required')
  }
  const configured = await readRunnerConfig(path)
  const db = database(configured.runnerDatabaseUrl)
  // A designated profile writes only once it names its deployment's designation exactly.
  const config = {
    ...configured,
    profile: await bindDesignatedProfile(db.pool, configured.deploymentId, configured.profile),
  }
  if (config.verifyOnly) {
    await requireVerifyOnlySwitched(db.pool, config)
  }
  const build = runnerBuild(config)
  DBOS.setConfig({
    name: 'bench-intake-apply',
    systemDatabaseUrl: config.schedulerDatabaseUrl,
    applicationVersion: build,
    executorID: `manual-${config.deploymentId}`,
    runAdminServer: false,
    systemDatabasePoolSize: 3,
    logLevel: 'ERROR',
  })
  const waits = dispatchWaits()
  const lifecycle = runnerLifecycle()
  const turns = writerTurns()
  const recordFiles = recordFilesPasses(turns, lifecycle, {
    pool: db.pool,
    config,
    stopping: lifecycle.stopping,
  })
  DBOS.registerWorkflow(
    async (payload: unknown) => {
      requireHandlerVersion(DBOS.applicationVersion, build)
      const workflowId = DBOS.workflowID
      if (!workflowId) {
        throw new Error('manual_workflow_context_required')
      }
      return durableDispatch(DBOS, workflowId, waits, () =>
        lifecycle.track(() =>
          turns.dispatch(() =>
            attemptManualDispatch(
              db.pool,
              config,
              workflowId,
              payload,
              recordFiles.checkForDispatch,
              lifecycle.stopping,
            ),
          ),
        ),
      )
    },
    { name: 'intakeCommand', maxRecoveryAttempts: DISPATCH_RECOVERY_ATTEMPTS },
  )
  await DBOS.launch()
  await DBOS.registerQueue(DISPATCH_QUEUE, { workerConcurrency: 1 })
  const scheduler = await DBOSClient.create({
    systemDatabaseUrl: config.schedulerDatabaseUrl,
    systemDatabasePoolSize: 2,
  })
  // Kept for every signal: a repeat while draining must not kill the runner before its apply child
  // and DBOS have stopped.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      lifecycle.stop()
    })
  }
  const revocationPasses = failureRun({
    failed: 'manual_revocation_pass_failed',
    recovered: 'manual_revocation_pass_recovered',
  })
  const revocations = keyedFailureRun({
    failed: 'manual_revoked_dispatch_settle_failed',
    recovered: 'manual_revoked_dispatch_settle_recovered',
  })
  writeMarker('stdout', runnerReadyLine(config.profile))
  try {
    while (!lifecycle.stopping()) {
      await dispatchManualCommands(db.pool, scheduler, config)
      // Independent of the queue, whose only worker a waiting dispatch may hold.
      try {
        await settleRevokedDispatches(db.pool, config, revocations)
        revocationPasses.succeeded()
      } catch (error) {
        revocationPasses.failed({ error })
      }
      recordFiles.next()
      await sleep(500)
    }
  } finally {
    await scheduler.destroy()
    await drainRunner(DBOS, lifecycle, 30000)
    await db.close()
  }
}

runEntrypoint(
  'runner',
  () => exitOnceStopped(main),
  () =>
    writeMarker(
      'stderr',
      'Manual runner stopped; inspect retained original-run authority before recovery.',
    ),
)
