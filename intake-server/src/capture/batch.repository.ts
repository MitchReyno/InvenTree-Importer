import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { streams, targets } from '#/db/schema.ts'
import {
  captureBatches,
  captureEditPublications,
  captureNotes,
  captureRevisions,
  captureSources,
} from './schema.ts'

type Scope = { actorId: string; targetId: string; targetContextId: string }

const batchColumns = {
  id: captureBatches.id,
  source_id: captureBatches.sourceId,
  actor_id: captureBatches.actorId,
  target_id: captureBatches.targetId,
  target_context_id: captureBatches.targetContextId,
  title: captureBatches.title,
  revision: sql<string>`${captureBatches.revision}::text`,
  archived: captureBatches.archived,
  stream_id: captureBatches.streamId,
  updated_at: captureBatches.updatedAt,
  creation_notices: captureBatches.creationNotices,
}

/** The IDs of every batch of one actor, target and context, archived ones included. */
export async function batchIdsInContext(
  db: Pool | PoolClient,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM public.capture_batch
     WHERE actor_id=$1 AND target_id=$2 AND target_context_id=$3`,
    [actorId, targetId, targetContextId],
  )
  return result.rows.map((row) => row.id)
}

/** The batch in the scope, read or locked: every lookup is actor and target/context scoped. */
function scopedBatch(client: PoolClient, scope: Scope, id: string) {
  return queryDatabase(client)
    .select(batchColumns)
    .from(captureBatches)
    .where(
      and(
        eq(captureBatches.id, id),
        eq(captureBatches.actorId, scope.actorId),
        eq(captureBatches.targetId, scope.targetId),
        eq(captureBatches.targetContextId, scope.targetContextId),
      ),
    )
}

export function selectBatch(client: PoolClient, scope: Scope, id: string) {
  return executeDatabaseQuery(scopedBatch(client, scope, id))
}

export function lockBatch(client: PoolClient, scope: Scope, id: string) {
  return executeDatabaseQuery(scopedBatch(client, scope, id).for('update'))
}

/** A page of the scope's batches, most recently updated first. */
export function selectBatches(
  client: Pool | PoolClient,
  scope: Scope,
  filter: { excludeArchived: boolean; q?: string; offset: number; limit: number },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select(batchColumns)
      .from(captureBatches)
      .where(
        and(
          eq(captureBatches.actorId, scope.actorId),
          eq(captureBatches.targetId, scope.targetId),
          eq(captureBatches.targetContextId, scope.targetContextId),
          filter.excludeArchived ? eq(captureBatches.archived, false) : undefined,
          filter.q
            ? sql`strpos(lower(${captureBatches.title}), lower(${filter.q})) > 0`
            : undefined,
        ),
      )
      .orderBy(desc(captureBatches.updatedAt), captureBatches.id)
      .offset(filter.offset)
      .limit(filter.limit),
  )
}

export function selectSource(client: PoolClient, sourceId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ namespace_key: captureSources.namespaceKey, created_by: captureSources.createdBy })
      .from(captureSources)
      .where(eq(captureSources.id, sourceId)),
  )
}

export function insertSource(
  client: PoolClient,
  source: { id: string; namespaceKey: string; createdBy: string },
) {
  return executeDatabaseQuery(queryDatabase(client).insert(captureSources).values(source))
}

/** The batch's event stream; its key names the batch. */
export function insertBatchStream(client: PoolClient, stream: string, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(streams)
      .values({ id: stream, streamKey: `capture:${id}` }),
  )
}

export function selectStreamHead(client: PoolClient, b: { stream_id: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ head: streams.head })
      .from(streams)
      .where(eq(streams.id, b.stream_id)),
  )
}

/** The target's current context, which fences reads made for an older one. */
export function selectTargetContext(client: Pool | PoolClient, binding: { targetId: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ context: targets.currentContextId })
      .from(targets)
      .where(eq(targets.id, binding.targetId)),
  )
}

export function insertBatch(client: PoolClient, batch: typeof captureBatches.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(captureBatches).values(batch))
}

/** Sets the title, keeping the current one where `title` is null. */
export function updateBatchTitle(client: PoolClient, id: string, title: string | null) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureBatches)
      .set({ title: sql`coalesce(${title}, ${captureBatches.title})` })
      .where(eq(captureBatches.id, id)),
  )
}

/** Sets the title and archive state, keeping each current one where its value is null. */
export function updateBatchTitleAndArchive(
  client: PoolClient,
  id: string,
  change: { title: string | null; archived: boolean | null },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureBatches)
      .set({
        title: sql`coalesce(${change.title}, ${captureBatches.title})`,
        archived: sql`coalesce(${change.archived}, ${captureBatches.archived})`,
      })
      .where(eq(captureBatches.id, id)),
  )
}

export function setBatchTitle(client: PoolClient, id: string, title: string) {
  return executeDatabaseQuery(
    queryDatabase(client).update(captureBatches).set({ title }).where(eq(captureBatches.id, id)),
  )
}

export function setBatchRevision(client: PoolClient, id: string, revision: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureBatches)
      .set({ revision: BigInt(revision), updatedAt: sql`now()` })
      .where(eq(captureBatches.id, id)),
  )
}

/** Retains a revision's exact command bytes; `agentSessionId` names the session that wrote it. */
export function insertRevision(
  client: PoolClient,
  revision: {
    batchId: string
    revision: string
    actorId: string
    agentSessionId?: string
    commandBytes: Buffer
    commandDigest: Buffer
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureRevisions)
      .values({ ...revision, revision: BigInt(revision.revision) }),
  )
}

export function insertEditPublication(client: PoolClient, id: string, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(captureEditPublications).values({ id, batchId }),
  )
}

export function deleteEditPublication(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client).delete(captureEditPublications).where(eq(captureEditPublications.id, id)),
  )
}

export function insertNote(
  client: PoolClient,
  note: { batchId: string; subjectId: string | null; text: string; actorId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureNotes)
      .values({ id: randomUUID(), ...note }),
  )
}

export function selectNotes(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureNotes.id,
        subject_id: captureNotes.subjectId,
        text: captureNotes.text,
        actor_id: captureNotes.actorId,
        created_at: captureNotes.createdAt,
      })
      .from(captureNotes)
      .where(eq(captureNotes.batchId, batchId))
      .orderBy(captureNotes.createdAt, captureNotes.id),
  )
}

/** The batch's revision as text. */
export function selectBatchRevision(client: PoolClient, batchId: string) {
  return client.query<{ revision: string }>(
    'SELECT revision::text AS revision FROM public.capture_batch WHERE id=$1',
    [batchId],
  )
}

type BatchScope = { actorId: string; targetId: string; targetContextId: string }

/** The batch's stream. */
export function selectBatchStream(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ streamId: captureBatches.streamId })
      .from(captureBatches)
      .where(eq(captureBatches.id, batchId)),
  )
}

/** Takes the batch row's share lock and returns its stream. */
export function shareBatchStream(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ streamId: captureBatches.streamId })
      .from(captureBatches)
      .where(eq(captureBatches.id, batchId))
      .for('share'),
  )
}

/** Takes the batch row's share lock. */
export function shareBatchRow(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: captureBatches.id })
      .from(captureBatches)
      .where(eq(captureBatches.id, batchId))
      .for('share'),
  )
}

/** Takes the batch row's share lock. */
export function shareBatch(client: PoolClient, batchId: string) {
  return client.query('SELECT 1 FROM public.capture_batch WHERE id=$1 FOR SHARE', [batchId])
}

/** Takes the batch row's share lock and returns whether it is archived, as the send gate does. */
export function shareBatchArchivedForSend(client: PoolClient, batchId: string) {
  return client.query<{ archived: boolean }>(
    'SELECT archived FROM public.capture_batch WHERE id=$1 FOR SHARE',
    [batchId],
  )
}

/** Takes the batch row's share lock and returns whether it is archived. */
export function shareBatchArchived(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ archived: captureBatches.archived })
      .from(captureBatches)
      .where(eq(captureBatches.id, batchId))
      .for('share'),
  )
}

/** Takes the batch row's no-key-update lock. */
export function lockBatchNoKeyUpdate(client: PoolClient, batchId: string) {
  return client.query('SELECT 1 FROM public.capture_batch WHERE id=$1 FOR NO KEY UPDATE', [batchId])
}

/** Takes the scoped batch's share lock and returns its stream and whether it is archived. */
export function shareScopedBatch(client: PoolClient, scope: BatchScope, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ streamId: captureBatches.streamId, archived: captureBatches.archived })
      .from(captureBatches)
      .where(
        and(
          eq(captureBatches.id, batchId),
          eq(captureBatches.actorId, scope.actorId),
          eq(captureBatches.targetId, scope.targetId),
          eq(captureBatches.targetContextId, scope.targetContextId),
        ),
      )
      .for('share'),
  )
}

/** Takes these live batches' share locks in ID order. */
export function shareLiveBatches(client: PoolClient, batchIds: string[]) {
  return client.query<{ id: string }>(
    `SELECT id FROM capture_batch WHERE id = ANY($1::uuid[]) AND NOT archived ORDER BY id FOR SHARE`,
    [batchIds],
  )
}

/** Locks the scoped batch for update and returns its stream. */
export function lockScopedBatch(client: PoolClient, scope: BatchScope, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: captureBatches.id, streamId: captureBatches.streamId })
      .from(captureBatches)
      // Pause and Resume group the scope's predicates in their own `and`.
      .where(
        and(
          eq(captureBatches.id, batchId),
          and(
            eq(captureBatches.actorId, scope.actorId),
            eq(captureBatches.targetId, scope.targetId),
            eq(captureBatches.targetContextId, scope.targetContextId),
          ),
        ),
      )
      .for('update'),
  )
}

/** Locks up to `limit` of the scope's live batches for update, in ID order. */
export function lockLiveScopedBatches(client: PoolClient, scope: BatchScope, limit: number) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: captureBatches.id, streamId: captureBatches.streamId })
      .from(captureBatches)
      .where(
        and(
          and(
            eq(captureBatches.actorId, scope.actorId),
            eq(captureBatches.targetId, scope.targetId),
            eq(captureBatches.targetContextId, scope.targetContextId),
          ),
          eq(captureBatches.archived, false),
        ),
      )
      .orderBy(asc(captureBatches.id))
      .limit(limit)
      .for('update'),
  )
}

/** The titles of these batches of the scope. */
export function selectBatchTitles(
  client: PoolClient,
  binding: BatchScope,
  batchIds: readonly string[],
) {
  return client.query<{ id: string; title: string }>(
    `SELECT id, title
       FROM public.capture_batch
      WHERE actor_id = $1
        AND target_id = $2
        AND target_context_id = $3
        AND id = ANY($4::uuid[])`,
    [binding.actorId, binding.targetId, binding.targetContextId, batchIds],
  )
}

/** The batch of a source in this actor's target and context. */
export function selectSourceBatch(
  client: PoolClient,
  actorId: string,
  plan: { sourceId: string; targetId: string; contextId: string },
) {
  return client.query<{ id: string }>(
    `SELECT id FROM capture_batch
     WHERE source_id=$1 AND actor_id=$2 AND target_id=$3 AND target_context_id=$4`,
    [plan.sourceId, actorId, plan.targetId, plan.contextId],
  )
}

/** The batch, if it is in this scope. */
export function selectScopedBatchRow(client: PoolClient, config: BatchScope, batchId: string) {
  return client.query(
    `SELECT 1 FROM public.capture_batch
      WHERE id=$1 AND actor_id=$2 AND target_id=$3 AND target_context_id=$4`,
    [batchId, config.actorId, config.targetId, config.targetContextId],
  )
}
