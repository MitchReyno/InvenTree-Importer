import { database } from '#/db/database.ts'
import { BlobStore } from '#/media/blob-store.ts'
import { readMediaStoreIdentity } from '#/media/store-identity.ts'
import { drainMedia } from '#/media/drain.ts'
import { localSlots } from '#/media/local-launcher.ts'
import { stopEventLine, stopReport, stopSummary } from '#/media/stop-report.ts'
import { readDevState } from './state.ts'

async function main() {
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
    process.stdout.write('DEV_MEDIA_READY\n')
    const binding = {
      actorId: state.identity.actor,
      targetId: state.identity.target,
      targetContextId: state.identity.context,
    }
    await drainMedia(db.pool, store, binding, image, await localSlots(), stop.signal)
  } catch (error) {
    stopped = error
  }
  try {
    await db.close()
  } catch (error) {
    if (stopped === undefined) {
      stopped = error
    }
  }
  if (stopped !== undefined) {
    throw stopped
  }
}

main().catch((error: unknown) => {
  const report = stopReport(error)
  process.stderr.write(`${stopEventLine('development_decoder_stopped', report)}\n`)
  process.stderr.write(`${stopSummary(report)}\n`)
  process.exitCode = 1
})
