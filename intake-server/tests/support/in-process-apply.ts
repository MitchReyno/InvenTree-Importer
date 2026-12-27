import { executeRun, type ApplyDependencies } from '#/execution/apply.service.ts'
import { ExternalGate, WriterConnection } from '#/execution/ownership.service.ts'
import {
  sendRecordFiles,
  type RecordFilesInput,
} from '#/execution/record-files/record-files-apply.service.ts'
import type { manualFixture } from './manual.ts'

type Fixture = Awaited<ReturnType<typeof manualFixture>>

interface InProcessChild {
  checkpoint?: ApplyDependencies['checkpoint']
  /** The supervisor's stop signal, which makes the next health check refuse to send. */
  stopped?: () => boolean
  profile?: Partial<ApplyDependencies['profile']>
}

export interface InProcessApply extends InProcessChild {
  recoveryIds?: string[]
}

/** Applies a run in this process under the apply role, with explicit claims, as the child does. */
export function applyInProcess(fixture: Fixture, runId: string, options: InProcessApply = {}) {
  return asChild(fixture, options, (deps) => executeRun(deps, runId, options.recoveryIds ?? []))
}

/** Sends a settled round's provenance files, as the same child does. */
export function sendFilesInProcess(
  fixture: Fixture,
  runId: string,
  input: RecordFilesInput,
  options: InProcessChild = {},
) {
  return asChild(fixture, options, (deps) => sendRecordFiles(deps, runId, input))
}

async function asChild<T>(
  fixture: Fixture,
  { checkpoint, stopped = () => false, profile }: InProcessChild,
  work: (deps: ApplyDependencies) => Promise<T>,
) {
  const gate = new ExternalGate(fixture.gateRoot)
  const claim = await gate.claim()
  const writer = new WriterConnection(fixture.apply.url)
  try {
    await writer.acquire(fixture.runnerConfig.deploymentId)
    return await work({
      pool: fixture.apply.pool,
      writer,
      gate,
      claimToken: claim.token,
      profile: { ...fixture.runnerConfig.profile, ...profile },
      stopped,
      mediaStore: fixture.store,
      checkpoint,
    })
  } finally {
    await writer.close()
    await claim.releaseAfterReap()
  }
}
