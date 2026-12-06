import { EFFECTS_VERSIONS } from '#/execution/effects/effects-plan.ts'
import { DBOS, DBOSClient } from '@dbos-inc/dbos-sdk'
import { database } from '#/db/database.ts'
import { MEDIA_EXECUTOR_BUILD, MEDIA_CAPABILITY } from '#/execution/media-plan.ts'
import { EXECUTOR_BUILD } from '#/execution/plan.ts'
import { requireHandlerVersion } from '#/workers/delivery.ts'
import { dispatchManualCommands, executeManualDispatch } from './runner.ts'
import { readRunnerConfig } from './runner-config.ts'
import { requireVerifyOnlySwitched } from './cutover.ts'

/** Explicit process entry point. The web process never imports this module. */
async function main() {
  const path = process.env.INTAKE_RUNNER_CONFIG
  if (!path) {
    throw new Error('manual_runner_configuration_required')
  }
  const config = await readRunnerConfig(path)
  const db = database(config.runnerDatabaseUrl)
  if (config.verifyOnly) {
    await requireVerifyOnlySwitched(db.pool, config)
  }
  // A runner serves one build: its effects version's, else media or stock.
  const effectsVersion = Object.values(EFFECTS_VERSIONS).find(
    (version) => version.capability === config.profile.effectsCapability,
  )
  const build =
    effectsVersion?.build ??
    (config.profile.attachmentCapability === MEDIA_CAPABILITY
      ? MEDIA_EXECUTOR_BUILD
      : EXECUTOR_BUILD)
  DBOS.setConfig({
    name: 'bench-intake-apply',
    systemDatabaseUrl: config.schedulerDatabaseUrl,
    applicationVersion: build,
    executorID: `manual-${config.deploymentId}`,
    runAdminServer: false,
    systemDatabasePoolSize: 3,
    logLevel: 'ERROR',
  })
  DBOS.registerWorkflow(
    async (payload: unknown) => {
      requireHandlerVersion(DBOS.applicationVersion, build)
      const workflowId = DBOS.workflowID
      if (!workflowId) {
        throw new Error('manual_workflow_context_required')
      }
      return DBOS.runStep(() => executeManualDispatch(db.pool, config, workflowId, payload), {
        name: 'originalSupervisedApply',
        retriesAllowed: false,
      })
    },
    { name: 'intakeCommand' },
  )
  await DBOS.launch()
  await DBOS.registerQueue('bench-apply', { workerConcurrency: 1 })
  const scheduler = await DBOSClient.create({
    systemDatabaseUrl: config.schedulerDatabaseUrl,
    systemDatabasePoolSize: 2,
  })
  let stopping = false
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      stopping = true
    })
  }
  process.stdout.write('Bench Intake owned-fake manual runner ready.\n')
  try {
    while (!stopping) {
      await dispatchManualCommands(db.pool, scheduler, config)
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  } finally {
    await scheduler.destroy()
    await DBOS.shutdown({ workflowCompletionTimeoutMS: 30000 })
    await db.close()
  }
}

main().catch(() => {
  process.stderr.write(
    'Manual runner stopped; inspect retained original-run authority before recovery.\n',
  )
  process.exitCode = 1
})
