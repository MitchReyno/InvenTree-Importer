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
  type ManualRunnerConfig,
} from './runner.service.ts'
import { dispatchWaits, durableDispatch, exitOnceStopped } from './dispatch-wait.ts'
import { readRunnerConfig, runnerReadyLine } from './runner-config.ts'
import { requireVerifyOnlySwitched } from '#/review/cutover.service.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import { writeMarker } from '#/events/interface-lines.ts'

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
  DBOS.registerWorkflow(
    async (payload: unknown) => {
      requireHandlerVersion(DBOS.applicationVersion, build)
      const workflowId = DBOS.workflowID
      if (!workflowId) {
        throw new Error('manual_workflow_context_required')
      }
      return durableDispatch(DBOS, workflowId, waits, () =>
        attemptManualDispatch(db.pool, config, workflowId, payload),
      )
    },
    { name: 'intakeCommand' },
  )
  await DBOS.launch()
  await DBOS.registerQueue(DISPATCH_QUEUE, { workerConcurrency: 1 })
  const scheduler = await DBOSClient.create({
    systemDatabaseUrl: config.schedulerDatabaseUrl,
    systemDatabasePoolSize: 2,
  })
  let stopping = false
  // Kept for every signal: a repeat while draining must not kill the runner before its apply child
  // and DBOS have stopped.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      stopping = true
    })
  }
  writeMarker('stdout', runnerReadyLine(config.profile))
  try {
    while (!stopping) {
      await dispatchManualCommands(db.pool, scheduler, config)
      await sleep(500)
    }
  } finally {
    await scheduler.destroy()
    await DBOS.shutdown({ workflowCompletionTimeoutMS: 30000 })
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
