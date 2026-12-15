import { systemClock } from '#/time/clock.ts'
import { database } from '#/db/database.ts'
import { BlobStore } from '#/media/blob-store.service.ts'
import { readMediaStoreIdentity } from '#/media/store-identity.service.ts'
import { drainMedia } from '#/media/drain.ts'
import { localSlots } from '#/media/local-launcher.ts'
import { stopReport, stopSummary } from '#/media/stop-report.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import { writeWhole, type EventLog } from '#/events/log.ts'
import { writeMarker } from '#/events/interface-lines.ts'
import { readDevState } from './state.ts'

async function main(log: EventLog) {
  const state = await readDevState(process.env.INTAKE_APP_STATE!)
  const image = process.env.INTAKE_MEDIA_DECODER_IMAGE
  if (!image || !/^sha256:[a-f0-9]{64}$/.test(image)) {
    throw new Error('immutable_decoder_required')
  }
  const db = database(state.mediaUrl)
  const stop = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => stop.abort())
  }
  // Closing the pool must not replace the exception that stopped decoding.
  let stopped: unknown
  try {
    const store = await BlobStore.initialize(state.blobRoot, await readMediaStoreIdentity(db.pool))
    writeMarker('stdout', 'DEV_MEDIA_READY')
    const binding = {
      actorId: state.identity.actor,
      targetId: state.identity.target,
      targetContextId: state.identity.context,
    }
    await drainMedia(
      db.pool,
      store,
      binding,
      image,
      await localSlots(),
      stop.signal,
      log,
      systemClock,
    )
  } catch (error) {
    stopped = error
  }
  try {
    await db.close()
  } catch (error) {
    if (stopped === undefined) {
      stopped = error
    } else {
      log.write('media_database_close_failed', { error })
    }
  }
  if (stopped !== undefined) {
    throw stopped
  }
}

runEntrypoint(
  'dev-media',
  main, // The summary is built from the redacted report, so it is written as it stands.
  (error) => writeWhole(2, `${stopSummary(stopReport(error))}\n`),
  'development_decoder_stopped',
  systemClock,
)
