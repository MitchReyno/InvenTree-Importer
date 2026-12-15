import { randomUUID } from 'node:crypto'

import { and, asc, desc, eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

import type { CaptureBinding as Binding } from './model.ts'
import {
  batchDefaults,
  captureReferenceDraftIdentities,
  captureReferenceDrafts,
  captureSettingNotes,
  captureSettingsIntents,
} from './schema.ts'

export function selectLatestSettingsIntent(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(captureSettingsIntents)
      .where(eq(captureSettingsIntents.batchId, batchId))
      .orderBy(desc(captureSettingsIntents.version))
      .limit(1),
  )
}

export function insertSettingsIntent(
  client: PoolClient,
  intent: Omit<typeof captureSettingsIntents.$inferInsert, 'id'>,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureSettingsIntents)
      .values({ id: randomUUID(), ...intent }),
  )
}

/** The latest note of each scope. */
export function selectLatestSettingNotes(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([captureSettingNotes.scope])
      .from(captureSettingNotes)
      .where(eq(captureSettingNotes.batchId, batchId))
      .orderBy(asc(captureSettingNotes.scope), desc(captureSettingNotes.version)),
  )
}

export function insertSettingNote(
  client: PoolClient,
  note: Omit<typeof captureSettingNotes.$inferInsert, 'id'>,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureSettingNotes)
      .values({ id: randomUUID(), ...note }),
  )
}

/** The latest version of each reference draft, retired ones included. */
export function selectReferenceDraftHeads(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([captureReferenceDrafts.draftId])
      .from(captureReferenceDrafts)
      .where(eq(captureReferenceDrafts.batchId, batchId))
      .orderBy(asc(captureReferenceDrafts.draftId), desc(captureReferenceDrafts.version)),
  )
}

export function insertReferenceDraftIdentity(
  client: PoolClient,
  identity: typeof captureReferenceDraftIdentities.$inferInsert,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(captureReferenceDraftIdentities).values(identity),
  )
}

export function insertReferenceDraft(
  client: PoolClient,
  draft: Omit<typeof captureReferenceDrafts.$inferInsert, 'id'>,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureReferenceDrafts)
      .values({ id: randomUUID(), ...draft }),
  )
}

function defaultsScope(binding: Binding) {
  return and(
    eq(batchDefaults.actorId, binding.actorId),
    eq(batchDefaults.targetId, binding.targetId),
    eq(batchDefaults.targetContextId, binding.targetContextId),
  )
}

export async function selectBatchDefaults(client: Pool | PoolClient, binding: Binding) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client).select().from(batchDefaults).where(defaultsScope(binding)),
  )
  return rows[0]
}

type DefaultValues = { locationPk: bigint | null; supplierPk: bigint | null }

/** Writes the first defaults row; returns nothing when another save got there first. */
export function insertBatchDefaults(
  client: PoolClient,
  binding: Binding,
  values: DefaultValues,
  revision: bigint,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(batchDefaults)
      .values({
        actorId: binding.actorId,
        targetId: binding.targetId,
        targetContextId: binding.targetContextId,
        ...values,
        revision,
      })
      .onConflictDoNothing()
      .returning(),
  )
}

/** Replaces the defaults saved at `expected`; returns nothing when they have moved on. */
export function updateBatchDefaults(
  client: PoolClient,
  binding: Binding,
  values: DefaultValues,
  expected: bigint,
  revision: bigint,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(batchDefaults)
      .set({ ...values, revision })
      .where(and(defaultsScope(binding), eq(batchDefaults.revision, expected)))
      .returning(),
  )
}

/** The saved defaults and the agent's new-batch fields, read in one statement. */
export function selectCreationDefaults(pool: Pool, binding: Binding) {
  // One statement, so the copied defaults and agent fields were saved together.
  return pool.query<{
    location_pk: string | null
    supplier_pk: string | null
    auto_tags: boolean | null
    instructions: string | null
  }>(
    `SELECT
       (SELECT location_pk::text FROM public.batch_defaults
         WHERE actor_id=$1 AND target_id=$2 AND target_context_id=$3) AS location_pk,
       (SELECT supplier_pk::text FROM public.batch_defaults
         WHERE actor_id=$1 AND target_id=$2 AND target_context_id=$3) AS supplier_pk,
       (SELECT auto_tags_default FROM public.agent_settings
         WHERE actor_id=$1 AND target_id=$2 AND target_context_id=$3) AS auto_tags,
       (SELECT new_batch_instructions FROM public.agent_settings
         WHERE actor_id=$1 AND target_id=$2 AND target_context_id=$3) AS instructions`,
    [binding.actorId, binding.targetId, binding.targetContextId],
  )
}
