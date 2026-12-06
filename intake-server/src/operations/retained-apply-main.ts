// One-shot trusted step for an installed Apply runner after migration 0065; see the deployment README.
import { database } from '#/db/database.ts'
import { upgradeRetainedApply } from './retained-apply.ts'

async function main() {
  const runnerConfigPath = process.env.INTAKE_RUNNER_CONFIG
  if (!runnerConfigPath) {
    throw new Error('runner_configuration_required')
  }
  const db = database('postgresql://postgres@127.0.0.1/intake')
  try {
    const outcome = await upgradeRetainedApply(db.pool, {
      runnerConfigPath,
      earlierWriterExited: process.env.INTAKE_EARLIER_WRITER_EXITED === '1',
    })
    process.stdout.write(`retained_apply_${outcome}\n`)
  } finally {
    await db.close()
  }
}

main().catch((error: unknown) => {
  const code = error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'failed'
  process.stderr.write(`retained_apply_upgrade_refused ${code}\n`)
  process.exitCode = 1
})
