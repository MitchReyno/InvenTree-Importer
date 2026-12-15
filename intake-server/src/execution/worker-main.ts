import '#/time/install.ts'
import { systemClock } from '#/time/clock.ts'
import { readMediaStoreIdentity } from '#/media/store-identity.service.ts'
import { BlobStore } from '#/media/blob-store.service.ts'
import { database } from '#/db/database.ts'
import { loadRun } from './authority.service.ts'
import { executeRun } from './apply.service.ts'
import { ExternalGate, WriterConnection } from './ownership.service.ts'
import type { WorkerInput } from './supervisor.ts'
import { settled } from '#/events/settled.ts'
import { processLog, type EventLog } from '#/events/log.ts'
import { registerConfigSecrets } from '#/redaction/secrets.ts'

let log: EventLog | undefined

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
      const runLog = processLog({ role: 'apply', level: input.logLevel, clock: systemClock })
      log = runLog
      const db = database(input.databaseUrl)
      const writer = new WriterConnection(input.databaseUrl)
      try {
        const authority = await loadRun(db.pool, input.runId)
        await writer.acquire(authority.plan.deploymentId)
        const result = await executeRun(
          {
            pool: db.pool,
            mediaStore: input.mediaBlobRoot
              ? await BlobStore.initialize(
                  input.mediaBlobRoot,
                  await readMediaStoreIdentity(db.pool),
                )
              : undefined,
            writer,
            gate: new ExternalGate(input.gateRoot),
            claimToken: input.claimToken,
            profile: input.profile,
            stopped: () => stopping,
          },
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
        runLog.write('apply_run_failed', { run_id: input.runId, error })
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
      ;(log ?? processLog({ role: 'apply', level: 'error', clock: systemClock })).write(
        'process_stopped',
        { error },
      )
      process.exit(1)
    },
  ),
)
