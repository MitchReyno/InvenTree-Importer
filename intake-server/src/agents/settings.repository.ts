import { and, eq, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import type { CaptureBinding } from '#/capture/model.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import type { Statements } from '#/db/statements.ts'
import type { ProviderRow } from './model.ts'
import { agentProviderSettings, agentSettings, agentSettingsSaveReceipts } from './schema.ts'

export function settingsScope(binding: CaptureBinding) {
  return and(
    eq(agentSettings.actorId, binding.actorId),
    eq(agentSettings.targetId, binding.targetId),
    eq(agentSettings.targetContextId, binding.targetContextId),
  )
}

export function selectSessionLimit(
  client: PoolClient,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ limit: agentSettings.sessionConcurrency })
      .from(agentSettings)
      .where(
        and(
          eq(agentSettings.actorId, actorId),
          eq(agentSettings.targetId, targetId),
          eq(agentSettings.targetContextId, targetContextId),
        ),
      ),
  )
}

/** The scope's settings revision alone, on any statement runner. No row before the first save. */
export function selectSettingsRevision(
  db: Statements,
  binding: Pick<CaptureBinding, 'actorId' | 'targetId' | 'targetContextId'>,
) {
  return db.query<{ revision: string }>(
    `SELECT revision::text AS revision
     FROM public.agent_settings
     WHERE actor_id = $1 AND target_id = $2 AND target_context_id = $3`,
    [binding.actorId, binding.targetId, binding.targetContextId],
  )
}

export function lockSettingsRevision(client: PoolClient | Pool, binding: CaptureBinding) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ revision: agentSettings.revision })
      .from(agentSettings)
      .where(settingsScope(binding))
      .for('share'),
  )
}

export function selectSettings(client: PoolClient | Pool, binding: CaptureBinding) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        row: agentSettings,
        providers: sql<ProviderRow[]>`(
          SELECT coalesce(json_agg(json_build_object(
            'provider', p.provider, 'enabled', p.enabled,
            'authentication', p.authentication, 'default_model', p.default_model,
            'default_effort', p.default_effort)), '[]'::json)
          FROM agent_provider_settings p
          WHERE p.actor_id = agent_settings.actor_id
            AND p.target_id = agent_settings.target_id
            AND p.target_context_id = agent_settings.target_context_id)`,
      })
      .from(agentSettings)
      .where(settingsScope(binding)),
  )
}

export function selectSaveReceipt(client: PoolClient, saveId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(agentSettingsSaveReceipts)
      .where(eq(agentSettingsSaveReceipts.saveId, saveId)),
  )
}

export function selectReceiptState(client: PoolClient, binding: CaptureBinding) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ revision: agentSettings.revision, through: agentSettings.receiptsPrunedThrough })
      .from(agentSettings)
      .where(settingsScope(binding)),
  )
}

export function insertSaveReceipt(
  client: PoolClient,
  row: typeof agentSettingsSaveReceipts.$inferInsert,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(agentSettingsSaveReceipts)
      .values(row)
      .onConflictDoNothing()
      .returning({ saveId: agentSettingsSaveReceipts.saveId }),
  )
}

export function insertSettings(client: PoolClient, row: typeof agentSettings.$inferInsert) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(agentSettings).values(row).onConflictDoNothing().returning(),
  )
}

export function updateSettings(
  client: PoolClient,
  legacy:
    | {
        effort?: string | undefined
        model: string
        provider: 'codex' | 'claude'
        authentication: 'api_key' | 'subscription'
      }
    | undefined,
  fields: {
    defaultProvider: 'codex' | 'claude' | null
    stageSelections: {
      research?:
        { effort?: string | undefined; model: string; provider: 'codex' | 'claude' } | undefined
      images?:
        { effort?: string | undefined; model: string; provider: 'codex' | 'claude' } | undefined
      inventory?:
        { effort?: string | undefined; model: string; provider: 'codex' | 'claude' } | undefined
      examine?:
        { effort?: string | undefined; model: string; provider: 'codex' | 'claude' } | undefined
    }
    stageInstructions: {
      research?: string | undefined
      images?: string | undefined
      examine?: string | undefined
    }
    sessionConcurrency: number
    researchLotsPerSession: number
    imagesLotsPerSession: number
    newBatchInstructions: string
    partDescriptionStyle: string
    autoTagsDefault: boolean
    lowConfidence: 'provisional' | 'holding'
    importantFields: ('quantity' | 'packaging' | 'date_code' | 'condition')[]
    webPublicPages: boolean
    webPreferDatasheets: boolean
  },
  revision: bigint,
  binding: CaptureBinding,
  revision2: bigint,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSettings)
      .set({ ...legacy, ...fields, revision: revision })
      .where(and(settingsScope(binding), eq(agentSettings.revision, revision2)))
      .returning(),
  )
}

export function upsertProviderSettings(
  client: PoolClient,
  row: typeof agentProviderSettings.$inferInsert,
  set: {
    enabled: boolean
    authentication: 'api_key' | 'subscription'
    defaultModel: string
    defaultEffort: string | null
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(agentProviderSettings)
      .values(row)
      .onConflictDoUpdate({
        target: [
          agentProviderSettings.actorId,
          agentProviderSettings.targetId,
          agentProviderSettings.targetContextId,
          agentProviderSettings.provider,
        ],
        set: set,
      }),
  )
}

export function deletePrunedReceipts(
  client: PoolClient,
  actorId: string,
  targetId: string,
  targetContextId: string,
  prunedThrough: string,
  receiptMaxAge: '7 days',
) {
  return client.query(
    `WITH pruned AS (
       DELETE FROM agent_settings_save_receipt
       WHERE actor_id = $1 AND target_id = $2 AND target_context_id = $3
         AND (revision <= $4 OR saved_at < clock_timestamp() - $5::interval)
       RETURNING revision
     )
     UPDATE agent_settings
     SET receipts_pruned_through = GREATEST(
       receipts_pruned_through,
       (SELECT max(revision) FROM pruned)
     )
     WHERE actor_id = $1 AND target_id = $2 AND target_context_id = $3
       AND EXISTS (SELECT 1 FROM pruned)`,
    [actorId, targetId, targetContextId, prunedThrough, receiptMaxAge],
  )
}

export function lockSettingsSave(client: PoolClient, key: string) {
  return client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key])
}
