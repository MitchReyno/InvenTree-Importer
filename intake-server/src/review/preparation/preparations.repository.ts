import type { Pool, PoolClient } from 'pg'
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import {
  manualApprovals,
  manualOrderReadings,
  manualPreparationLots,
  manualPreparationMedia,
  manualPreparationArchives,
  manualPreparationRecordBases,
  manualPreparationReviews,
  manualPreparations,
  manualPrepareCommands,
  manualPrepareOutcomes,
  manualReviews,
} from '#/review/schema.ts'

export const preparationColumns = {
  id: manualPreparations.id,
  match_validation_digest: manualPreparations.matchValidationDigest,
  batch_id: manualPreparations.batchId,
  prepare_command_id: manualPreparations.prepareCommandId,
  actor_id: manualPreparations.actorId,
  target_revision: sql<string>`${manualPreparations.targetRevision}::text`,
  plan_bytes: manualPreparations.planBytes,
  plan_digest: manualPreparations.planDigest,
  review_bytes: manualPreparations.reviewBytes,
  review_digest: manualPreparations.reviewDigest,
  dependency_bytes: manualPreparations.dependencyBytes,
  dependency_digest: manualPreparations.dependencyDigest,
  preview_bytes: manualPreparations.previewBytes,
  created_at: manualPreparations.createdAt,
}

export const prepareCommandColumns = {
  id: manualPrepareCommands.id,
  batch_id: manualPrepareCommands.batchId,
  actor_id: manualPrepareCommands.actorId,
  deployment_id: manualPrepareCommands.deploymentId,
  target_id: manualPrepareCommands.targetId,
  context_id: manualPrepareCommands.contextId,
  dependency_bytes: manualPrepareCommands.dependencyBytes,
  dependency_digest: manualPrepareCommands.dependencyDigest,
  review_bytes: manualPrepareCommands.reviewBytes,
  review_digest: manualPrepareCommands.reviewDigest,
  created_at: manualPrepareCommands.createdAt,
}

type Actor = { actorId: string }
type Dependency = { bytes: Buffer; digest: Buffer }

export function insertPrepareCommand(
  client: PoolClient,
  commandId: string,
  batchId: string,
  config: Actor,
  binding: { deploymentId: string; targetId: string; contextId: string },
  material: Dependency,
  reviewBytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(manualPrepareCommands)
      .values({
        id: commandId,
        batchId,
        actorId: config.actorId,
        deploymentId: binding.deploymentId,
        targetId: binding.targetId,
        contextId: binding.contextId,
        dependencyBytes: material.bytes,
        dependencyDigest: material.digest,
        reviewBytes,
        reviewDigest: sha256(reviewBytes),
      }),
  )
}

export function selectPrepareCommand(
  client: PoolClient,
  config: Actor,
  row: { prepare_command_id: string; batch_id: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select(prepareCommandColumns)
      .from(manualPrepareCommands)
      .where(
        and(
          eq(manualPrepareCommands.id, row.prepare_command_id),
          eq(manualPrepareCommands.batchId, row.batch_id),
          eq(manualPrepareCommands.actorId, config.actorId),
        ),
      ),
  )
}

/** The retained outcome of a prepare command, if its last transaction committed one. */
export function selectPrepareOutcome(pool: Pool, commandId: string | undefined) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({
        response_bytes: manualPrepareOutcomes.responseBytes,
        response_digest: manualPrepareOutcomes.responseDigest,
      })
      .from(manualPrepareOutcomes)
      .where(sql`${manualPrepareOutcomes.commandId} = ${commandId ?? null}`),
  )
}

export function selectPreparationOutcome(client: PoolClient, row: { prepare_command_id: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        command_id: manualPrepareOutcomes.commandId,
        response_bytes: manualPrepareOutcomes.responseBytes,
        response_digest: manualPrepareOutcomes.responseDigest,
      })
      .from(manualPrepareOutcomes)
      .where(eq(manualPrepareOutcomes.commandId, row.prepare_command_id)),
  )
}

export function insertPrepareOutcome(client: PoolClient, commandId: string, bytes: Buffer) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(manualPrepareOutcomes)
      .values({
        commandId,
        responseBytes: bytes,
        responseDigest: sha256(bytes),
      }),
  )
}

export function insertPreparation(
  client: PoolClient,
  preparationId: string,
  batchId: string,
  commandId: string,
  config: Actor,
  targetRevision: bigint,
  encoded: Dependency,
  reviewBytes: Buffer,
  reviewDigest: Buffer,
  material: Dependency,
  previewBytes: Buffer,
  matchValidationDigest: Buffer | null,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(manualPreparations).values({
      id: preparationId,
      batchId,
      prepareCommandId: commandId,
      actorId: config.actorId,
      targetRevision,
      planBytes: encoded.bytes,
      planDigest: encoded.digest,
      reviewBytes,
      reviewDigest,
      dependencyBytes: material.bytes,
      dependencyDigest: material.digest,
      previewBytes,
      matchValidationDigest,
    }),
  )
}

export function selectPreparation(client: PoolClient, config: Actor, preparationId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select(preparationColumns)
      .from(manualPreparations)
      .where(
        and(
          eq(manualPreparations.id, preparationId),
          eq(manualPreparations.actorId, config.actorId),
        ),
      ),
  )
}

/** A batch's unapproved preparations by the actor, newest first. */
export function selectUnapprovedPreparationIds(
  client: PoolClient,
  config: Actor,
  batchId: string,
  limit: number,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: manualPreparations.id })
      .from(manualPreparations)
      .leftJoin(manualApprovals, eq(manualApprovals.preparationId, manualPreparations.id))
      .where(
        and(
          eq(manualPreparations.batchId, batchId),
          eq(manualPreparations.actorId, config.actorId),
          isNull(manualApprovals.id),
        ),
      )
      .orderBy(desc(manualPreparations.createdAt), desc(manualPreparations.id))
      .limit(limit),
  )
}

/** A batch's unapproved preparations by the actor with their dependency bytes, newest first. */
export function selectPendingPreparations(
  client: PoolClient,
  batchId: string,
  actorId: string,
  limit: number,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: manualPreparations.id,
        dependencyBytes: manualPreparations.dependencyBytes,
        dependencyDigest: manualPreparations.dependencyDigest,
      })
      .from(manualPreparations)
      .leftJoin(manualApprovals, eq(manualApprovals.preparationId, manualPreparations.id))
      .where(
        and(
          eq(manualPreparations.batchId, batchId),
          eq(manualPreparations.actorId, actorId),
          isNull(manualApprovals.id),
        ),
      )
      .orderBy(desc(manualPreparations.createdAt), desc(manualPreparations.id))
      .limit(limit),
  )
}

export function insertPreparationReview(
  client: PoolClient,
  batchId: string,
  preparationId: string,
  review: { subjectId: string; reviewId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(manualPreparationReviews).values({
      batchId,
      preparationId,
      subjectId: review.subjectId,
      reviewId: review.reviewId,
    }),
  )
}

/** The reviews a preparation indexed, joined to the reviews they name. */
export function selectPreparationReviews(
  client: PoolClient,
  row: { batch_id: string; id: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        subject_id: manualPreparationReviews.subjectId,
        review_id: manualPreparationReviews.reviewId,
        actor_id: manualReviews.actorId,
        dependency_bytes: manualReviews.dependencyBytes,
        dependency_digest: manualReviews.dependencyDigest,
      })
      .from(manualPreparationReviews)
      .innerJoin(
        manualReviews,
        and(
          eq(manualReviews.batchId, manualPreparationReviews.batchId),
          eq(manualReviews.subjectId, manualPreparationReviews.subjectId),
          eq(manualReviews.id, manualPreparationReviews.reviewId),
        ),
      )
      .where(
        and(
          eq(manualPreparationReviews.batchId, row.batch_id),
          eq(manualPreparationReviews.preparationId, row.id),
        ),
      ),
  )
}

export function insertPreparationLot(
  client: PoolClient,
  batchId: string,
  preparationId: string,
  effect: { lot_id: string; contribution_key: string },
  review: { reviewId: string },
  capture: { sourceId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(manualPreparationLots).values({
      batchId,
      preparationId,
      lotId: effect.lot_id,
      reviewId: review.reviewId,
      sourceId: capture.sourceId,
      contributionKey: effect.contribution_key,
    }),
  )
}

export function selectPreparationLots(client: PoolClient, row: { batch_id: string; id: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        batch_id: manualPreparationLots.batchId,
        preparation_id: manualPreparationLots.preparationId,
        lot_id: manualPreparationLots.lotId,
        review_id: manualPreparationLots.reviewId,
        source_id: manualPreparationLots.sourceId,
        contribution_key: manualPreparationLots.contributionKey,
      })
      .from(manualPreparationLots)
      .where(
        and(
          eq(manualPreparationLots.batchId, row.batch_id),
          eq(manualPreparationLots.preparationId, row.id),
        ),
      ),
  )
}

export function selectPreparationLotIds(client: PoolClient, preparationId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ lotId: manualPreparationLots.lotId })
      .from(manualPreparationLots)
      .where(eq(manualPreparationLots.preparationId, preparationId))
      .orderBy(asc(manualPreparationLots.lotId)),
  )
}

export function insertPreparationMedia(
  client: PoolClient,
  batchId: string,
  preparationId: string,
  subjectId: string,
  actorId: string,
  inputs: Dependency,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(manualPreparationMedia).values({
      batchId,
      preparationId,
      subjectId,
      actorId,
      manifestBytes: inputs.bytes,
      manifestDigest: inputs.digest,
    }),
  )
}

export function selectPreparationMedia(client: PoolClient, batchId: string, preparationId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        subjectId: manualPreparationMedia.subjectId,
        manifestBytes: manualPreparationMedia.manifestBytes,
        manifestDigest: manualPreparationMedia.manifestDigest,
      })
      .from(manualPreparationMedia)
      .where(
        and(
          eq(manualPreparationMedia.batchId, batchId),
          eq(manualPreparationMedia.preparationId, preparationId),
        ),
      )
      .orderBy(asc(manualPreparationMedia.subjectId)),
  )
}

export function insertPreparationBasis(
  client: PoolClient,
  preparationId: string,
  basis: { bytes: Buffer; digest: Buffer },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(manualPreparationRecordBases)
      .values({ preparationId, basisBytes: basis.bytes, basisDigest: basis.digest }),
  )
}

export function selectPreparationBasis(client: Pool | PoolClient, preparationId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        basis_bytes: manualPreparationRecordBases.basisBytes,
        basis_digest: manualPreparationRecordBases.basisDigest,
      })
      .from(manualPreparationRecordBases)
      .where(eq(manualPreparationRecordBases.preparationId, preparationId)),
  )
}

export function insertPreparationArchive(
  client: PoolClient,
  preparationId: string,
  list: { bytes: Buffer; digest: Buffer },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(manualPreparationArchives)
      .values({ preparationId, listBytes: list.bytes, listDigest: list.digest }),
  )
}

export function selectPreparationArchive(client: Pool | PoolClient, preparationId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ listBytes: manualPreparationArchives.listBytes })
      .from(manualPreparationArchives)
      .where(eq(manualPreparationArchives.preparationId, preparationId)),
  )
}

export function insertOrderReading(
  client: PoolClient,
  prepareCommandId: string,
  reading: { bytes: Buffer; digest: Buffer },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(manualOrderReadings)
      .values({ prepareCommandId, readingBytes: reading.bytes, readingDigest: reading.digest }),
  )
}

export function selectOrderReading(client: PoolClient, prepareCommandId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        reading_bytes: manualOrderReadings.readingBytes,
        reading_digest: manualOrderReadings.readingDigest,
      })
      .from(manualOrderReadings)
      .where(eq(manualOrderReadings.prepareCommandId, prepareCommandId)),
  )
}
