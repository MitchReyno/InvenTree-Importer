import '#/time/install.ts'
import { systemClock } from '#/time/clock.ts'
import { readMediaStoreIdentity } from './store-identity.service.ts'
import { mediaRuntimeConfig } from './runtime-config.ts'
import { database } from '#/db/database.ts'
import { id } from '#/execution/plan.ts'
import { BlobStore } from './blob-store.service.ts'
import { runMediaCommand, type MediaCommandOutcome } from './worker.service.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import type { EventLog } from '#/events/log.ts'
import { writeMarker } from '#/events/interface-lines.ts'

const OUTCOME_MESSAGES: Record<MediaCommandOutcome, string> = {
  decoded: 'One retained media command processed.',
  busy: 'No command acquired. The decoder is busy.',
  deferred:
    'The decoder refused the claimed command as busy. It was deferred; run the worker again.',
  idle: 'No eligible unclaimed media command.',
}

/** Explicit one-command local worker. No inventory/provider credentials or .env discovery. */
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
  const db = database(databaseUrl)
  try {
    const store = await BlobStore.initialize(blobRoot, await readMediaStoreIdentity(db.pool))
    const outcome = await runMediaCommand(
      db.pool,
      store,
      { actorId, targetId, targetContextId },
      image,
      { log },
    )
    writeMarker('stdout', OUTCOME_MESSAGES[outcome])
  } finally {
    await db.close()
  }
}

runEntrypoint(
  'media-worker',
  main,
  () =>
    writeMarker(
      'stderr',
      'Media worker stopped; inspect retained command state before any new request.',
    ),
  undefined,
  systemClock,
)
