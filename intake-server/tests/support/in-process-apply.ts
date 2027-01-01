import pg from 'pg'
import { executeRun, type ApplyDependencies } from '#/execution/apply.service.ts'
import { ExternalGate, WriterConnection } from '#/execution/ownership.service.ts'
import {
  sendRecordFiles,
  type RecordFilesDependencies,
  type RecordFilesInput,
} from '#/execution/record-files/record-files-apply.service.ts'
import type { ManualDispatchApply, ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import type { manualFixture } from './manual.ts'

type Fixture = Awaited<ReturnType<typeof manualFixture>>

interface InProcessChild {
  checkpoint?: ApplyDependencies['checkpoint']
  /** The supervisor's stop signal, which makes the next health check refuse to send. */
  stopped?: () => boolean
  profile?: Partial<ApplyDependencies['profile']>
  config?: ManualRunnerConfig
}

interface InProcessFiles extends InProcessChild {
  /** Stands in for opening the fixture's media store. */
  openMediaStore?: RecordFilesDependencies['openMediaStore']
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
  { openMediaStore = async () => fixture.store!, ...options }: InProcessFiles = {},
) {
  return asChild(fixture, options, ({ mediaStore: _opened, ...deps }) =>
    sendRecordFiles({ ...deps, openMediaStore }, runId, input),
  )
}

async function asChild<T>(
  fixture: Fixture,
  { checkpoint, stopped = () => false, profile, config }: InProcessChild,
  work: (deps: ApplyDependencies) => Promise<T>,
) {
  const runnerConfig = config ?? fixture.runnerConfig
  if (
    runnerConfig.mediaBlobRoot !== undefined &&
    runnerConfig.mediaBlobRoot !== fixture.runnerConfig.mediaBlobRoot
  ) {
    throw new Error('in_process_apply_media_blob_root_override_unsupported')
  }
  const ownPool =
    runnerConfig.applyDatabaseUrl !== fixture.apply.url
      ? new pg.Pool({ connectionString: runnerConfig.applyDatabaseUrl, max: 4 })
      : undefined
  const gate = new ExternalGate(runnerConfig.gateRoot)
  const claim = await gate.claim()
  const writer = new WriterConnection(runnerConfig.applyDatabaseUrl)
  try {
    await writer.acquire(runnerConfig.deploymentId)
    return await work({
      pool: ownPool ?? fixture.apply.pool,
      writer,
      gate,
      claimToken: claim.token,
      profile: { ...runnerConfig.profile, ...profile },
      stopped,
      mediaStore: fixture.store,
      checkpoint,
    })
  } finally {
    await writer.close()
    await claim.releaseAfterReap()
    await ownPool?.end()
  }
}

/**
 * A `ManualDispatchApply` dependency for `executeManualDispatch` that runs `executeRun` in process
 * with the same gate claim, writer ownership and profile the supervised apply child would take.
 */
export function inProcessDispatchApply(
  fixture: Fixture,
  options: Omit<InProcessApply, 'recoveryIds' | 'config'> = {},
): ManualDispatchApply {
  return (config, runId, recoveryIds) =>
    applyInProcess(fixture, runId, { ...options, config, recoveryIds })
}
