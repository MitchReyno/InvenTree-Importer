import { withDecoderAdmission } from './decoder-admission.ts'
import { prepareMediaTransaction } from './transaction.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { and, eq, isNotNull, notExists, or } from 'drizzle-orm'
import { captureBatches } from '#/capture/schema.ts'
import type { MediaDerivedRecipeDto } from '@invimport/contracts'
import {
  mediaDecodeClaims,
  mediaDecodeCommands,
  mediaDecodeDeferrals,
  mediaDecodeResults,
  mediaPreviews,
  mediaPreviewRenditions,
  mediaVersions,
  mediaDerivations,
} from './schema.ts'
import { appendEvent, sha256 } from '#/db/authority.ts'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { type CaptureBinding } from '#/capture/model.ts'
import { BlobStore, lockBlob } from './blob-store.ts'
import { lockMediaRevision } from './commands.ts'
import { retainBlob } from './blob-reference.ts'
import { decodeIsolated, type DispatchOptions } from './decoder-runner.ts'
import { DecoderDispatcherBusyError } from './dispatcher-client.ts'
import { discardLog, type EventLog } from '#/events/log.ts'
import { MEDIA_TOOLCHAIN, type DecodedMedia } from '@invimport/media-decoder/protocol'
import { DECODER_BUILD } from './repository.ts'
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
    const db = queryDatabase(client)
    const commands = await executeDatabaseQuery(
      db
        .select({
          id: mediaDecodeCommands.id,
          batch_id: mediaDecodeCommands.batchId,
          version_id: mediaDecodeCommands.versionId,
          derivation_id: mediaDecodeCommands.derivationId,
          evidence_id: mediaVersions.evidenceId,
          blob_digest: mediaVersions.blobDigest,
          actor_id: mediaVersions.actorId,
          recipe_bytes: mediaDerivations.recipeBytes,
          recipe_digest: mediaDerivations.recipeDigest,
          deferral: mediaDecodeDeferrals.commandId,
        })
        .from(mediaDecodeCommands)
        .innerJoin(
          mediaVersions,
          and(
            eq(mediaVersions.id, mediaDecodeCommands.versionId),
            eq(mediaVersions.batchId, mediaDecodeCommands.batchId),
          ),
        )
        .innerJoin(captureBatches, eq(captureBatches.id, mediaDecodeCommands.batchId))
        .leftJoin(mediaDerivations, eq(mediaDerivations.id, mediaDecodeCommands.derivationId))
        .leftJoin(mediaDecodeDeferrals, eq(mediaDecodeDeferrals.commandId, mediaDecodeCommands.id))
        .where(
          and(
            eq(mediaDecodeCommands.build, DECODER_BUILD),
            eq(captureBatches.actorId, binding.actorId),
            eq(captureBatches.targetId, binding.targetId),
            eq(captureBatches.targetContextId, binding.targetContextId),
            or(
              notExists(
                db
                  .select({ commandId: mediaDecodeClaims.commandId })
                  .from(mediaDecodeClaims)
                  .where(eq(mediaDecodeClaims.commandId, mediaDecodeCommands.id)),
              ),
              isNotNull(mediaDecodeDeferrals.commandId),
            ),
          ),
        )
        .orderBy(mediaDecodeCommands.createdAt, mediaDecodeCommands.id)
        .limit(1)
        .for('update', { of: mediaDecodeCommands, skipLocked: true }),
    )
    const candidate = commands[0]
    if (!candidate) {
      return null
    }
    const { deferral, ...command } = candidate
    const taken = deferral
      ? await executeDatabaseQuery(
          queryDatabase(client)
            .delete(mediaDecodeDeferrals)
            .where(eq(mediaDecodeDeferrals.commandId, command.id))
            .returning({ commandId: mediaDecodeDeferrals.commandId }),
        )
      : await executeDatabaseQuery(
          queryDatabase(client)
            .insert(mediaDecodeClaims)
            .values({ commandId: command.id, ownerId: randomUUID() })
            .onConflictDoNothing()
            .returning({ commandId: mediaDecodeClaims.commandId }),
        )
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
    await executeDatabaseQuery(
      queryDatabase(client).insert(mediaDecodeDeferrals).values({ commandId: command.id }),
    )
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
  await executeDatabaseQuery(
    queryDatabase(client)
      .insert(mediaVersions)
      .values({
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
      }),
  )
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
    await executeDatabaseQuery(
      queryDatabase(client)
        .insert(mediaDecodeResults)
        .values({
          commandId: command.id,
          state: decoded.state,
          decoderBuild: `${DECODER_BUILD};${MEDIA_TOOLCHAIN};${image}`,
        }),
    )
    if (decoded.state === 'ready') {
      const versionId = await publishDerivedVersion(client, store, command, decoded)
      for (const page of decoded.pages) {
        const blob = await store.publish(client, page.bytes)
        await retainBlob(client, blob)
        const previewId = randomUUID()
        await executeDatabaseQuery(
          queryDatabase(client)
            .insert(mediaPreviews)
            .values({
              id: previewId,
              batchId: command.batch_id,
              versionId,
              commandId: command.id,
              page: page.page,
              width: page.width,
              height: page.height,
              blobDigest: Buffer.from(blob.digest, 'hex'),
            }),
        )
        // Committed with the page in this transaction, so a page never exposes a partial set.
        for (const item of page.renditions) {
          const rendition = await store.publish(client, item.bytes)
          await retainBlob(client, rendition)
          await executeDatabaseQuery(
            queryDatabase(client)
              .insert(mediaPreviewRenditions)
              .values({
                previewId,
                batchId: command.batch_id,
                size: item.size,
                width: item.width,
                height: item.height,
                blobDigest: Buffer.from(rendition.digest, 'hex'),
              }),
          )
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

/** How a media command dispatches, and where an interrupted decode is recorded. */
export interface MediaCommandOptions extends DispatchOptions {
  log?: EventLog
}

/**
 * Reserve a slot before claiming. An explicit busy refusal after the claim defers the command.
 * An ambiguous interruption retains its terminal outcome.
 */
export async function runMediaCommand(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  image: string,
  dispatch: MediaCommandOptions = {},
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
    const log = (dispatch.log ?? discardLog()).child({ batch_id: command.batch_id })
    log.write('media_decode_interrupted', { command_id: command.id, error })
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
  dispatch: MediaCommandOptions = {},
) {
  const outcome = await runMediaCommand(pool, store, binding, image, dispatch)
  return outcome === 'decoded' || outcome === 'deferred'
}
