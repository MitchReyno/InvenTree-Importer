import { database } from '#/db/database.ts'
import { executeRun, type ApplyDependencies } from '#/execution/apply.service.ts'
import { ExternalGate, WriterConnection } from '#/execution/ownership.service.ts'
import type { ManualDispatchApply, ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import type { manualFixture } from './manual.ts'

export interface InProcessApply {
  config?: ManualRunnerConfig
  recoveryIds?: string[]
  checkpoint?: ApplyDependencies['checkpoint']
  /** The supervisor's stop signal, which makes the next health check refuse to send. */
  stopped?: () => boolean
}

/** Applies a run in this process under the apply role, with explicit claims, as the child does. */
export async function applyInProcess(
  fixture: Awaited<ReturnType<typeof manualFixture>>,
  runId: string,
  options: InProcessApply = {},
) {
  const runConfig = options.config ?? fixture.runnerConfig
  if (runConfig.mediaBlobRoot !== fixture.runnerConfig.mediaBlobRoot) {
    throw new Error('in_process_apply_media_blob_root_override_unsupported')
  }
  const gate = new ExternalGate(runConfig.gateRoot)
  const claim = await gate.claim()
  const writer = new WriterConnection(runConfig.applyDatabaseUrl)
  const ownPool =
    runConfig.applyDatabaseUrl === fixture.apply.url ? null : database(runConfig.applyDatabaseUrl)
  try {
    await writer.acquire(runConfig.deploymentId)
    return await executeRun(
      {
        pool: ownPool ? ownPool.pool : fixture.apply.pool,
        writer,
        gate,
        claimToken: claim.token,
        profile: { ...runConfig.profile },
        stopped: options.stopped ?? (() => false),
        mediaStore: fixture.store,
        checkpoint: options.checkpoint,
      },
      runId,
      options.recoveryIds ?? [],
    )
  } finally {
    await writer.close()
    if (ownPool) {
      await ownPool.close()
    }
    await claim.releaseAfterReap()
  }
}

/** A `ManualDispatchApply` stand-in that runs `applyInProcess` without spawning an apply child. */
export function inProcessDispatchApply(
  fixture: Awaited<ReturnType<typeof manualFixture>>,
): ManualDispatchApply {
  return (config, runId, recoveryIds) => applyInProcess(fixture, runId, { config, recoveryIds })
}
