import { and, asc, eq, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import type { CaptureBinding } from '#/capture/model.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { commands } from '#/db/schema.ts'

import { mediaCommandBindings, mediaCommandPins } from './schema.ts'

export interface RetainedVersion {
  id: string
  evidence_id: string
  kind: string
  blob_digest: Buffer
  byte_size: string
  media_type: string
  source_version_id: string | null
  recipe_digest: Buffer | null
}

/** Joined read: the binding counts only while `db`'s command row keeps the same owner. */
export function selectCommandBinding(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  commandId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        bytes: mediaCommandBindings.manifestBytes,
        digest: mediaCommandBindings.manifestDigest,
      })
      .from(mediaCommandBindings)
      .innerJoin(commands, eq(commands.id, mediaCommandBindings.commandId))
      .where(
        and(
          eq(mediaCommandBindings.commandId, commandId),
          eq(mediaCommandBindings.batchId, batchId),
          eq(mediaCommandBindings.actorId, binding.actorId),
          eq(mediaCommandBindings.targetId, binding.targetId),
          eq(mediaCommandBindings.targetContextId, binding.targetContextId),
          eq(commands.actorId, binding.actorId),
          eq(commands.targetId, binding.targetId),
          eq(commands.targetContextId, binding.targetContextId),
        ),
      ),
  )
}

export function selectCommandPins(client: PoolClient, commandId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        versionId: mediaCommandPins.versionId,
        digest: mediaCommandPins.blobDigest,
        batchId: mediaCommandPins.batchId,
      })
      .from(mediaCommandPins)
      .where(eq(mediaCommandPins.commandId, commandId))
      .orderBy(asc(mediaCommandPins.versionId)),
  )
}

export interface ApprovalPin {
  approvalId: string
  batchId: string
  sourceId: string
  targetId: string
  originalKey: string
  versionId: string
  blobDigest: Buffer
}

export function insertApprovalPin(client: PoolClient, pin: ApprovalPin) {
  return client.query(
    `INSERT INTO public.media_approval_pin(approval_id,batch_id,source_id,target_id,original_key,version_id,blob_digest)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [
      pin.approvalId,
      pin.batchId,
      pin.sourceId,
      pin.targetId,
      pin.originalKey,
      pin.versionId,
      pin.blobDigest,
    ],
  )
}

export function selectApprovalPinVersions(client: Pick<PoolClient, 'query'>, approvalId: string) {
  return client.query<RetainedVersion>(
    `SELECT v.id,v.evidence_id,v.kind,v.blob_digest,b.byte_size,v.media_type,
            v.source_version_id,v.recipe_digest
     FROM public.media_approval_pin p JOIN public.media_version v ON v.id=p.version_id AND v.batch_id=p.batch_id
     JOIN public.media_blob b ON b.digest=p.blob_digest AND b.digest=v.blob_digest
     WHERE p.approval_id=$1`,
    [approvalId],
  )
}

/** This is a later command lock, never a new digest/batch/lane lock. */
export async function advisoryLockCommandPin(client: PoolClient, commandId: string) {
  await executeDatabaseQuery(
    queryDatabase(client).execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended('bench-media-command-pin/1:' || ${commandId},0))`,
    ),
  )
}

export function selectCommandBindingManifest(client: PoolClient, commandId: string) {
  return client.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
    'SELECT manifest_bytes,manifest_digest FROM public.media_command_binding WHERE command_id=$1',
    [commandId],
  )
}

export interface CommandBinding {
  commandId: string
  batchId: string
  actorId: string
  targetId: string
  targetContextId: string
  manifestBytes: Buffer
  manifestDigest: Buffer
}

export function insertCommandBinding(client: PoolClient, row: CommandBinding) {
  return client.query(
    `INSERT INTO public.media_command_binding(command_id,batch_id,actor_id,target_id,target_context_id,manifest_bytes,manifest_digest)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [
      row.commandId,
      row.batchId,
      row.actorId,
      row.targetId,
      row.targetContextId,
      row.manifestBytes,
      row.manifestDigest,
    ],
  )
}

export function selectCommandPinSet(client: PoolClient, commandId: string) {
  return client.query<{
    version_id: string
    blob_digest: string
    batch_id: string
  }>(
    `SELECT version_id,encode(blob_digest,'hex') AS blob_digest,batch_id FROM public.media_command_pin
     WHERE command_id=$1 ORDER BY version_id`,
    [commandId],
  )
}

export interface CommandPin {
  commandId: string
  batchId: string
  versionId: string
  blobDigest: Buffer
}

export function insertCommandPin(client: PoolClient, pin: CommandPin) {
  return client.query(
    `INSERT INTO public.media_command_pin(command_id,batch_id,version_id,blob_digest)
       VALUES($1,$2,$3,$4)`,
    [pin.commandId, pin.batchId, pin.versionId, pin.blobDigest],
  )
}

/** Each item with an approval that pinned one of its versions. */
export function selectEvidenceApprovalPins(client: PoolClient, batchId: string) {
  return client.query<{ evidence_id: string; approval_id: string }>(
    `SELECT DISTINCT v.evidence_id, p.approval_id FROM public.media_approval_pin p
     JOIN public.media_version v ON v.id=p.version_id AND v.batch_id=p.batch_id
     WHERE p.batch_id=$1`,
    [batchId],
  )
}

/** Joined read: when each approval's run command was created. */
export function selectApprovalTimes(client: PoolClient, approvalIds: string[]) {
  return client.query<{ approval_id: string; approved_at: Date }>(
    `SELECT r.approval_id, c.created_at AS approved_at FROM public.executor_run r
     JOIN public.command c ON c.id=r.command_id WHERE r.approval_id = ANY($1::uuid[])`,
    [approvalIds],
  )
}
