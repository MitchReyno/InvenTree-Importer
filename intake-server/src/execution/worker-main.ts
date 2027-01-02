import '#/time/install.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { database } from '#/db/database.ts'
import { loadRun } from './authority.service.ts'
import { requireStillWanted } from '#/review/runner/still-wanted.service.ts'
import { executeRun } from './apply.service.ts'
import { sendRecordFiles } from './record-files/record-files-apply.service.ts'
import { ExternalGate, WriterConnection } from './ownership.service.ts'
import type { WorkerInput } from './supervisor.ts'
import { settled } from '#/events/settled.ts'
import { configureLog, log } from '#/events/log.ts'
import { registerConfigSecrets } from '#/redaction/secrets.ts'

let logConfigured = false

let started = false
let stopping = false
process.on('disconnect', () => {
  stopping = true
})
process.on('SIGTERM', () => {
  stopping = true
})
process.on(
  'message',
  settled(
    async (input: WorkerInput | { kind: string }) => {
      if ('kind' in input) {
        if (input.kind === 'stop') {
          stopping = true
        }
        return
      }
      if (started) {
        return
      }
      started = true
      // Registered before anything can fail: the URL, the target credential and the claim token.
      registerConfigSecrets(input)
      configureLog({ role: 'apply', level: input.logLevel })
      logConfigured = true
      const db = database(input.databaseUrl)
      const writer = new WriterConnection(input.databaseUrl)
      try {
        const authority = await loadRun(db.pool, input.runId)
        await writer.acquire(authority.plan.deploymentId)
        // Under the writer's lock, as another runner inspects what this child was started for.
        await requireStillWanted(db.pool, input.runId, {
          dispatchId: input.dispatchId,
          requestId: input.recordFiles?.requestId,
        })
        const { mediaBlobRoot } = input
        const openMediaStore = mediaBlobRoot
          ? async () => BlobStore.initialize(mediaBlobRoot, await readMediaStoreIdentity(db.pool))
          : undefined
        const deps = {
          pool: db.pool,
          writer,
          gate: new ExternalGate(input.gateRoot),
          claimToken: input.claimToken,
          profile: input.profile,
          stopped: () => stopping,
        }
        const result = input.recordFiles
          ? await sendRecordFiles({ ...deps, openMediaStore }, input.runId, input.recordFiles)
          : await executeRun(
              { ...deps, mediaStore: await openMediaStore?.() },
              input.runId,
              input.recoveryIds,
            )
        if (process.connected) {
          await new Promise<void>((resolve, reject) =>
            process.send!({ kind: 'result', result }, (error) =>
              error ? reject(error) : resolve(),
            ),
          )
        }
      } catch (error) {
        log.error({ event: 'apply_run_failed', run_id: input.runId, error })
        process.exitCode = 1
      } finally {
        await writer.close()
        await db.close()
        if (process.connected) {
          process.disconnect()
        }
      }
    },
    // A failed cleanup may leave connections open, so exit now, as the unhandled rejection did.
    (error) => {
      if (!logConfigured) {
        configureLog({ role: 'apply', level: 'error' })
      }
      log.error({ event: 'process_stopped', error })
      process.exit(1)
    },
  ),
)
