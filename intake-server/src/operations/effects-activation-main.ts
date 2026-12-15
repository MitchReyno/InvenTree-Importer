// Trusted operator command for the switch phase after the VM drain.
import '#/time/install.ts'
import { cutoverPhase } from '#/config.ts'
import { VM_AGENT_DRAIN_ENABLED } from '#/agents/drain-build.ts'
import { DrainIncomplete } from '#/agents/vm-drain.service.ts'
import { parseArgs } from 'node:util'
import { database } from '#/db/database.ts'
import { CutoverBlockedError } from '#/execution/cutover.service.ts'
import { id } from '#/execution/plan.ts'
import { operationalDatabase, requireOperationalDatabase } from './config.ts'
import {
  activateEffectsDeployment,
  EFFECTS_ACTIVATION_ENABLED,
} from './effects-activation.service.ts'
import { writeMarker, writeResult } from '#/events/interface-lines.ts'

async function main() {
  const { values } = parseArgs({
    options: {
      'runner-config': { type: 'string' },
      'config-dir': { type: 'string' },
      actor: { type: 'string' },
      origin: { type: 'string' },
      'confirm-inventory': { type: 'string' },
    },
    strict: true,
  })
  const databaseUrl = process.env.INTAKE_OP_DATABASE_URL
  const runnerConfigPath = values['runner-config']
  const actorId = values.actor
  if (!databaseUrl || !runnerConfigPath || !actorId) {
    throw new Error('explicit_effects_activation_arguments_required')
  }
  id(actorId)
  operationalDatabase(databaseUrl)
  const db = database(databaseUrl)
  try {
    await requireOperationalDatabase(db.pool, databaseUrl)
    if (cutoverPhase(process.env, VM_AGENT_DRAIN_ENABLED) === 'drain') {
      throw new Error('effects_activation_during_drain')
    }
    if (process.env.INTAKE_PROCESSING_PROFILE === 'shared-vm-agent/3') {
      throw new Error('effects_activation_before_switch')
    }
    const result = await activateEffectsDeployment(
      db.pool,
      {
        runnerConfigPath,
        ...(values['config-dir'] ? { configDir: values['config-dir'] } : {}),
        actorId,
        ...(values.origin ? { origin: values.origin } : {}),
        ...(values['confirm-inventory'] ? { confirmInventory: values['confirm-inventory'] } : {}),
      },
      { enabled: EFFECTS_ACTIVATION_ENABLED },
    )
    writeResult('stdout', { event: 'effects_activation_complete', ...result })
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
  if (error instanceof DrainIncomplete) {
    // The retained work's counts and the drain setting, so the operator sees what remains.
    return JSON.stringify({
      event: 'effects_activation_refused',
      code: error.code,
      ...error.context,
    })
  }
  const message = error instanceof Error ? error.message : ''
  const code = /^[a-z_]+$/.test(message) ? message : 'failed'
  return JSON.stringify({ event: 'effects_activation_refused', code })
}

main().catch((error: unknown) => {
  writeMarker('stderr', refusalLine(error))
  process.exitCode = 1
})
