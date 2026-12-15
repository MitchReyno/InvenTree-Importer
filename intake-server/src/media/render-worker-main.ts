import { systemClock } from '#/time/clock.ts'
import { drainMedia } from './drain.ts'
import { decoderSlots, localSlots } from './local-launcher.ts'
import { readMediaStoreIdentity } from './store-identity.service.ts'
import { mediaRuntimeConfig } from './runtime-config.ts'
import { database } from '#/db/database.ts'
import { id } from '#/execution/plan.ts'
import { BlobStore } from './blob-store.service.ts'
import { isolatedViewRenderer, runFigureRenderConsumer } from './figure-render-consumer.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import type { EventLog } from '#/events/log.ts'
import { writeMarker } from '#/events/interface-lines.ts'

/** Supervised figure render consumer. No inventory/provider credentials or .env discovery. */
async function main(log: EventLog) {
  const { databaseUrl, blobRoot } = mediaRuntimeConfig(process.env)
  const image = process.env.INTAKE_MEDIA_DECODER_IMAGE
  const actorId = process.env.INTAKE_ACTOR_ID
  const targetId = process.env.INTAKE_TARGET_ID
  const targetContextId = process.env.INTAKE_TARGET_CONTEXT_ID
  id(actorId)
  id(targetId)
  id(targetContextId)
  if (!image || image.length !== 71 || !/^sha256:[a-f0-9]{64}$/.test(image)) {
    throw new Error('explicit_media_worker_configuration_required')
  }
  const stop = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => stop.abort())
  }
  const db = database(databaseUrl)
  try {
    const store = await BlobStore.initialize(blobRoot, await readMediaStoreIdentity(db.pool))
    writeMarker('stdout', 'FIGURE_RENDER_READY')
    const mode = process.env.INTAKE_MEDIA_DRAIN ?? '0'
    if (mode === '1') {
      const slots = process.env.INTAKE_MEDIA_DISPATCH_SOCKET
        ? decoderSlots(process.env.INTAKE_MEDIA_DECODER_SLOTS)
        : await localSlots()
      await drainMedia(
        db.pool,
        store,
        { actorId, targetId, targetContextId },
        image,
        slots,
        stop.signal,
        log,
        systemClock,
      )
      return
    }
    if (mode !== '0') {
      throw new Error('invalid_media_drain_mode')
    }
    await runFigureRenderConsumer({
      pool: db.pool,
      store,
      binding: { actorId: actorId!, targetId: targetId!, targetContextId: targetContextId! },
      image,
      render: isolatedViewRenderer(image, systemClock),
      signal: stop.signal,
      log,
      clock: systemClock,
      onOutcome: (outcome) => {
        if (outcome !== 'idle') {
          log.write('figure_render', { outcome })
        }
      },
    })
  } finally {
    await db.close()
  }
}

runEntrypoint(
  'figure-render',
  main,
  () =>
    writeMarker('stderr', 'Figure render consumer stopped; queued renders stay for the next one.'),
  undefined,
  systemClock,
)
