import { withDecoderAdmission } from './decoder-admission.ts'
import { prepareMediaTransaction } from './transaction.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { MediaDerivedRecipeDto } from '@invimport/contracts'
import {
  deleteDeferral,
  insertClaim,
  insertDecodeResult,
  insertDeferral,
  lockNextClaimableDecodeCommand,
} from './decode.repository.ts'
import { insertVersion } from './evidence.repository.ts'
import { insertPreview, insertRendition } from './previews.repository.ts'
import { appendEvent, sha256 } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { type CaptureBinding } from '#/capture/model.ts'
import { BlobStore } from './blobs/blob-store.service.ts'
import { lockBlob } from './blobs/blob-locks.service.ts'
import { lockMediaRevision } from './batches.service.ts'
import { retainBlob } from './blobs/blob-reference.service.ts'
import { decodeIsolated, type DispatchOptions } from './decoder-runner.ts'
import { DecoderDispatcherBusyError } from './dispatcher-client.ts'
import { log, withLogContext } from '#/events/log.ts'
import { MEDIA_TOOLCHAIN, type DecodedMedia } from '@invimport/media-decoder/protocol'
import { DECODER_BUILD } from './media.service.ts'
import { retainedDerivedRecipe } from './projection.ts'

interface MediaCommand {
  id: string
  batch_id: string
  version_id: string
  derivation_id: string | null
  evidence_id: string
  blob_digest: Buffer
  recipe_bytes: Buffer | null
  recipe_digest: Buffer | null
  actor_id: string
}

/**
 * Takes the oldest command in the worker's scope that is unclaimed or deferred. A deferred command
 * keeps its claim, so taking it deletes its deferral instead; a worker whose read was overtaken by
 * another taking the same command, which its row lock doesn't reveal, takes nothing.
 */
async function claimCommand(pool: Pool, binding: CaptureBinding): Promise<MediaCommand | null> {
  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    const commands = await lockNextClaimableDecodeCommand(client, binding, DECODER_BUILD)
    const candidate = commands[0]
    if (!candidate) {
      return null
    }
    const { deferral, ...command } = candidate
    const taken = deferral
      ? await deleteDeferral(client, command.id)
      : await insertClaim(client, { commandId: command.id, ownerId: randomUUID() })
    if (!taken.length) {
      return null
    }
    return command
  })
}

/** Gives a claimed command back for a later run: the dispatcher was busy, so nothing ran. */
async function deferCommand(pool: Pool, command: MediaCommand) {
  await transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    await insertDeferral(client, command.id)
  })
}

/** Capture's crops and the lit crops Images confirms derive through the same decode. */
function retainedRecipe(command: MediaCommand): MediaDerivedRecipeDto | undefined {
  if (!command.derivation_id) {
    if (command.recipe_bytes || command.recipe_digest) {
      throw new Error('unexpected_decode_recipe')
    }
    return undefined
  }
  if (!command.recipe_bytes || !command.recipe_digest) {
    throw new Error('recipe_authority_missing')
  }
  return retainedDerivedRecipe(command.recipe_bytes, command.recipe_digest)
}

async function publishDerivedVersion(
  client: PoolClient,
  store: BlobStore,
  command: MediaCommand,
  decoded: Extract<DecodedMedia, { state: 'ready' }>,
) {
  if (!command.derivation_id) {
    return command.version_id
  }
  if (decoded.pages.length !== 1) {
    throw new Error('invalid_derived_page_count')
  }
  const blob = await store.publish(client, decoded.pages[0].bytes)
  await retainBlob(client, blob)
  await insertVersion(client, {
    id: command.derivation_id,
    batchId: command.batch_id,
    evidenceId: command.evidence_id,
    kind: 'derived',
    blobDigest: Buffer.from(blob.digest, 'hex'),
    mediaType: 'image/png',
    sourceVersionId: command.version_id,
    recipeBytes: command.recipe_bytes,
    recipeDigest: command.recipe_digest,
    actorId: command.actor_id,
  })
  return command.derivation_id
}

async function publishDecoded(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  command: MediaCommand,
  image: string,
  decoded: DecodedMedia | { state: 'interrupted'; toolchain: string; pages: [] },
) {
  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    const capture = await captureInTransaction(client, binding, command.batch_id)
    await lockMediaRevision(client, command.batch_id)
    const digests = decoded.pages.flatMap((page) =>
      [page.bytes, ...page.renditions.map((item) => item.bytes)].map((bytes) =>
        sha256(bytes).toString('hex'),
      ),
    )
    for (const digest of [...new Set(digests)].sort()) {
      await lockBlob(client, digest)
    }
    // Ready and every output are committed together after all durable publications.
    await insertDecodeResult(client, {
      commandId: command.id,
      state: decoded.state,
      decoderBuild: `${DECODER_BUILD};${MEDIA_TOOLCHAIN};${image}`,
    })
    if (decoded.state === 'ready') {
      const versionId = await publishDerivedVersion(client, store, command, decoded)
      for (const page of decoded.pages) {
        const blob = await store.publish(client, page.bytes)
        await retainBlob(client, blob)
        const previewId = randomUUID()
        await insertPreview(client, {
          id: previewId,
          batchId: command.batch_id,
          versionId,
          commandId: command.id,
          page: page.page,
          width: page.width,
          height: page.height,
          blobDigest: Buffer.from(blob.digest, 'hex'),
        })
        // Committed with the page in this transaction, so a page never exposes a partial set.
        for (const item of page.renditions) {
          const rendition = await store.publish(client, item.bytes)
          await retainBlob(client, rendition)
          await insertRendition(client, {
            previewId,
            batchId: command.batch_id,
            size: item.size,
            width: item.width,
            height: item.height,
            blobDigest: Buffer.from(rendition.digest, 'hex'),
          })
        }
      }
    }
    await appendEvent(client, capture.streamId, 'media_prepared', {
      batch_id: command.batch_id,
      version_id: command.derivation_id ?? command.version_id,
      state: decoded.state,
    })
  })
}

export type MediaCommandOutcome = 'decoded' | 'deferred' | 'busy' | 'idle'

/** How a media command dispatches. */
export type MediaCommandOptions = DispatchOptions

/**
 * Reserve a slot before claiming. An explicit busy refusal after the claim defers the command.
 * An ambiguous interruption retains its terminal outcome.
 */
export async function runMediaCommand(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  image: string,
  dispatch: MediaCommandOptions,
): Promise<MediaCommandOutcome> {
  return withDecoderAdmission<MediaCommandOutcome>(image, 'decode', 'busy', () =>
    processAdmittedCommand(pool, store, binding, image, dispatch),
  )
}

async function processAdmittedCommand(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  image: string,
  dispatch: MediaCommandOptions,
): Promise<MediaCommandOutcome> {
  const command = await claimCommand(pool, binding)
  if (!command) {
    return 'idle'
  }
  // From the claim until the command settles, every record carries its batch.
  // TODO(#961): a rejection that stops the process is recorded outside this context, without the batch.
  return withLogContext({ batch_id: command.batch_id }, () =>
    processClaimedCommand(pool, store, binding, image, dispatch, command),
  )
}

async function processClaimedCommand(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  image: string,
  dispatch: DispatchOptions,
  command: MediaCommand,
): Promise<MediaCommandOutcome> {
  let decoded: DecodedMedia | { state: 'interrupted'; toolchain: string; pages: [] }
  try {
    const bytes = await store.read(command.blob_digest.toString('hex'))
    decoded = await decodeIsolated(
      image,
      {
        version: 'media-decode/1',
        digest: command.blob_digest.toString('hex'),
        bytes,
        recipe: retainedRecipe(command),
      },
      dispatch,
    )
  } catch (error) {
    if (error instanceof DecoderDispatcherBusyError) {
      await deferCommand(pool, command)
      return 'deferred'
    }
    // Unknown infrastructure/library failures do not claim the source is malformed.
    log.warn({ event: 'media_decode_interrupted', command_id: command.id, error })
    decoded = { state: 'interrupted', toolchain: MEDIA_TOOLCHAIN, pages: [] }
  }
  await publishDecoded(pool, store, binding, command, image, decoded)
  return 'decoded'
}

/** Whether a command was taken, decoded or deferred; see `runMediaCommand`. */
export async function processMediaCommand(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  image: string,
  dispatch: MediaCommandOptions,
) {
  const outcome = await runMediaCommand(pool, store, binding, image, dispatch)
  return outcome === 'decoded' || outcome === 'deferred'
}
