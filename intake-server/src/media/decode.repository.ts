import type { PoolClient } from 'pg'
import { and, asc, eq, isNotNull, notExists, or } from 'drizzle-orm'
import { captureBatches } from '#/capture/schema.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  mediaDecodeClaims,
  mediaDecodeCommands,
  mediaDecodeDeferrals,
  mediaDecodeResults,
  mediaDerivations,
  mediaVersions,
} from './schema.ts'

export function insertDecodeCommand(
  client: PoolClient,
  command: typeof mediaDecodeCommands.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaDecodeCommands).values(command))
}

/** Inserts the derivation unless its ID exists; returns the inserted ID only. */
export function insertDerivationIfAbsent(
  client: PoolClient,
  row: typeof mediaDerivations.$inferInsert,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(mediaDerivations)
      .values(row)
      .onConflictDoNothing({ target: mediaDerivations.id })
      .returning({ id: mediaDerivations.id }),
  )
}

export function insertDerivation(client: PoolClient, row: typeof mediaDerivations.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaDerivations).values(row))
}

/**
 * Earlier derivations of these recipes that are queued or ready, by recipe digest. One that
 * failed is not reused.
 */
export function selectReusableDerivations(client: PoolClient, batchId: string, digests: Buffer[]) {
  return client.query<{ id: string; recipe_digest: Buffer }>(
    `SELECT DISTINCT ON (d.recipe_digest) d.id, d.recipe_digest
     FROM public.media_derivation d
     JOIN public.media_decode_command c ON c.derivation_id = d.id
     LEFT JOIN public.media_decode_result r ON r.command_id = c.id
     WHERE d.batch_id = $1
       AND d.recipe_digest = ANY($2::bytea[])
       AND (r.state IS NULL OR r.state = 'ready')
     ORDER BY d.recipe_digest, d.created_at, d.id`,
    [batchId, digests],
  )
}

export function selectBatchDerivations(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: mediaDerivations.id,
        evidence_id: mediaDerivations.evidenceId,
        recipe_bytes: mediaDerivations.recipeBytes,
        recipe_digest: mediaDerivations.recipeDigest,
        state: mediaDecodeResults.state,
        reason: mediaDecodeResults.reason,
        produced_version_id: mediaVersions.id,
      })
      .from(mediaDerivations)
      .innerJoin(mediaDecodeCommands, eq(mediaDecodeCommands.derivationId, mediaDerivations.id))
      .leftJoin(mediaDecodeResults, eq(mediaDecodeResults.commandId, mediaDecodeCommands.id))
      .leftJoin(mediaVersions, eq(mediaVersions.id, mediaDerivations.id))
      .where(eq(mediaDerivations.batchId, batchId))
      .orderBy(asc(mediaDerivations.createdAt), asc(mediaDerivations.id)),
  )
}

/**
 * Joined read: the oldest command in the worker's scope that is unclaimed or deferred, locked
 * and skipped by other workers.
 */
export function lockNextClaimableDecodeCommand(
  client: PoolClient,
  binding: CaptureBinding,
  build: string,
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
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
          eq(mediaDecodeCommands.build, build),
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
}

/** Takes a deferred command back; returns its ID only if the deferral was still there. */
export function deleteDeferral(client: PoolClient, commandId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .delete(mediaDecodeDeferrals)
      .where(eq(mediaDecodeDeferrals.commandId, commandId))
      .returning({ commandId: mediaDecodeDeferrals.commandId }),
  )
}

/** Claims the command unless claimed; returns its ID only if this insert took it. */
export function insertClaim(client: PoolClient, claim: typeof mediaDecodeClaims.$inferInsert) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(mediaDecodeClaims)
      .values(claim)
      .onConflictDoNothing()
      .returning({ commandId: mediaDecodeClaims.commandId }),
  )
}

export function insertDeferral(client: PoolClient, commandId: string) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(mediaDecodeDeferrals).values({ commandId }),
  )
}

export function insertDecodeResult(
  client: PoolClient,
  result: typeof mediaDecodeResults.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaDecodeResults).values(result))
}
