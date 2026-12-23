// One-shot trusted step for an installed Apply runner after migration 0065; see the deployment README.
import '#/time/install.ts'
import { database } from '#/db/database.ts'
import { PACKAGED_DATABASE } from './config.ts'
import { upgradeRetainedApply } from './retained-apply.service.ts'
import { writeMarker } from '#/events/interface-lines.ts'

async function main() {
  const runnerConfigPath = process.env.INTAKE_RUNNER_CONFIG
  if (!runnerConfigPath) {
    throw new Error('runner_configuration_required')
  }
  const db = database(`postgresql://postgres@127.0.0.1/${PACKAGED_DATABASE}`)
  try {
    const outcome = await upgradeRetainedApply(db.pool, {
      runnerConfigPath,
      earlierWriterExited: process.env.INTAKE_EARLIER_WRITER_EXITED === '1',
    })
    writeMarker('stdout', `retained_apply_${outcome}`)
  } finally {
    await db.close()
  }
}

main().catch((error: unknown) => {
  const code = error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'failed'
  writeMarker('stderr', `retained_apply_upgrade_refused ${code}`)
  process.exitCode = 1
})
