// Trusted operator command: activates a packaged target's `/3` effects deployment. It refuses,
// changing nothing, while this build's EFFECTS_ACTIVATION_ENABLED is false.
import { parseArgs } from 'node:util'
import { database } from '#/db/database.ts'
import { CutoverBlockedError } from '#/execution/cutover.ts'
import { id } from '#/execution/plan.ts'
import { operationalDatabase, requireOperationalDatabase } from './config.ts'
import { activateEffectsDeployment, EFFECTS_ACTIVATION_ENABLED } from './effects-activation.ts'

async function main() {
  const { values } = parseArgs({
    options: {
      'runner-config': { type: 'string' },
      'stage-runner-config': { type: 'string' },
      'verify-runner-config': { type: 'string' },
      actor: { type: 'string' },
      origin: { type: 'string' },
      'confirm-inventory': { type: 'string' },
    },
    strict: true,
  })
  const databaseUrl = process.env.INTAKE_OP_DATABASE_URL
  const runnerConfigPath = values['runner-config']
  const stageRunnerConfigPath = values['stage-runner-config']
  const verifyRunnerConfigPath = values['verify-runner-config']
  const actorId = values.actor
  if (
    !databaseUrl ||
    !runnerConfigPath ||
    !stageRunnerConfigPath ||
    !verifyRunnerConfigPath ||
    !actorId
  ) {
    throw new Error('explicit_effects_activation_arguments_required')
  }
  id(actorId)
  operationalDatabase(databaseUrl)
  const db = database(databaseUrl)
  try {
    await requireOperationalDatabase(db.pool, databaseUrl)
    const result = await activateEffectsDeployment(
      db.pool,
      {
        runnerConfigPath,
        stageRunnerConfigPath,
        verifyRunnerConfigPath,
        actorId,
        ...(values.origin ? { origin: values.origin } : {}),
        ...(values['confirm-inventory'] ? { confirmInventory: values['confirm-inventory'] } : {}),
      },
      { enabled: EFFECTS_ACTIVATION_ENABLED },
    )
    process.stdout.write(`${JSON.stringify({ event: 'effects_activation_complete', ...result })}\n`)
  } finally {
    await db.close()
  }
}

/** A fixed code, and the blocking runs for a refused switch; never a path or a database URL. */
function refusalLine(error: unknown) {
  if (error instanceof CutoverBlockedError) {
    return JSON.stringify({
      event: 'effects_activation_refused',
      code: error.code,
      blockers: error.blockers,
    })
  }
  const message = error instanceof Error ? error.message : ''
  const code = /^[a-z_]+$/.test(message) ? message : 'failed'
  return JSON.stringify({ event: 'effects_activation_refused', code })
}

main().catch((error: unknown) => {
  process.stderr.write(`${refusalLine(error)}\n`)
  process.exitCode = 1
})
