import { executeRun, type ApplyDependencies } from '#/execution/apply.service.ts'
import { ExternalGate, WriterConnection } from '#/execution/ownership.service.ts'
import type { manualFixture } from './manual.ts'

export interface InProcessApply {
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
  const gate = new ExternalGate(fixture.gateRoot)
  const claim = await gate.claim()
  const writer = new WriterConnection(fixture.apply.url)
  try {
    await writer.acquire(fixture.runnerConfig.deploymentId)
    return await executeRun(
      {
        pool: fixture.apply.pool,
        writer,
        gate,
        claimToken: claim.token,
        profile: { ...fixture.runnerConfig.profile },
        stopped: options.stopped ?? (() => false),
        mediaStore: fixture.store,
        checkpoint: options.checkpoint,
      },
      runId,
      options.recoveryIds ?? [],
    )
  } finally {
    await writer.close()
    await claim.releaseAfterReap()
  }
}
