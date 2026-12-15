import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import type {
  AgentSelectionDto,
  AgentSettingsDto,
  SessionInboxItemDto,
  SessionOutboxItemDto,
  SessionStateDto,
} from '@invimport/contracts'

/** What a held slot's turn may have started outside its worker; see migration 0040. */
export type TurnChildKind = 'none' | 'host' | 'vm'

type AgentStageSelectionsDto = AgentSettingsDto['stage_selections']
type AgentStageInstructionsDto = AgentSettingsDto['stage_instructions']

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })

export const agentSettings = pgTable(
  'agent_settings',
  {
    actorId: uuid('actor_id').notNull(),
    targetId: uuid('target_id').notNull(),
    targetContextId: uuid('target_context_id').notNull(),
    revision: bigint({ mode: 'bigint' }).notNull(),
    provider: text().$type<AgentSelectionDto['provider']>().notNull(),
    authentication: text().$type<AgentSelectionDto['authentication']>().notNull(),
    model: text().notNull(),
    sessionConcurrency: smallint('session_concurrency').notNull().default(3),
    researchLotsPerSession: smallint('research_lots_per_session').notNull().default(5),
    imagesLotsPerSession: smallint('images_lots_per_session').notNull().default(8),
    defaultProvider: text('default_provider').$type<AgentSelectionDto['provider']>(),
    stageSelections: jsonb('stage_selections')
      .$type<AgentStageSelectionsDto>()
      .notNull()
      .default({}),
    stageInstructions: jsonb('stage_instructions')
      .$type<AgentStageInstructionsDto>()
      .notNull()
      .default({}),
    newBatchInstructions: text('new_batch_instructions').notNull().default(''),
    partDescriptionStyle: text('part_description_style').notNull().default(''),
    autoTagsDefault: boolean('auto_tags_default').notNull().default(false),
    webPublicPages: boolean('web_public_pages').notNull().default(true),
    webPreferDatasheets: boolean('web_prefer_datasheets').notNull().default(true),
    /** The highest revision whose save receipt has been pruned; 0 while none has. */
    receiptsPrunedThrough: bigint('receipts_pruned_through', { mode: 'bigint' })
      .notNull()
      .default(0n),
  },
  (table) => [primaryKey({ columns: [table.actorId, table.targetId, table.targetContextId] })],
)
/** One per applied settings save, written in the save's transaction and pruned per scope. */
export const agentSettingsSaveReceipts = pgTable('agent_settings_save_receipt', {
  saveId: uuid('save_id').primaryKey(),
  actorId: uuid('actor_id').notNull(),
  targetId: uuid('target_id').notNull(),
  targetContextId: uuid('target_context_id').notNull(),
  payloadSha256: bytea('payload_sha256').notNull(),
  baseRevision: bigint('base_revision', { mode: 'bigint' }).notNull(),
  revision: bigint({ mode: 'bigint' }).notNull(),
  savedAt: timestamp('saved_at', { withTimezone: true }).notNull().defaultNow(),
})
/** One row per provider, written with its parent `agent_settings` row and under its revision. */
export const agentProviderSettings = pgTable(
  'agent_provider_settings',
  {
    actorId: uuid('actor_id').notNull(),
    targetId: uuid('target_id').notNull(),
    targetContextId: uuid('target_context_id').notNull(),
    provider: text().$type<AgentSelectionDto['provider']>().notNull(),
    enabled: boolean().notNull(),
    authentication: text().$type<AgentSelectionDto['authentication']>().notNull(),
    defaultModel: text('default_model').notNull(),
    /** Null is Default: the CLI's own default applies and nothing is sent. */
    defaultEffort: text('default_effort'),
  },
  (table) => [
    primaryKey({
      columns: [table.actorId, table.targetId, table.targetContextId, table.provider],
    }),
  ],
)
export const agentSessions = pgTable('agent_session', {
  attemptId: uuid('attempt_id').primaryKey(),
  queuedAt: timestamp('queued_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  nativeSessionId: text('native_session_id'),
  actualModel: text('actual_model'),
  /** The sealed effort, once a turn has passed it to the CLI. */
  sentEffort: text('sent_effort'),
  progress: text()
    .$type<'queued' | 'starting' | 'responding' | 'settled'>()
    .notNull()
    .default('queued'),
  /** Session profiles only; `/1` rows keep these null. */
  sessionState: text('session_state').$type<SessionStateDto>(),
  sessionLineageId: uuid('session_lineage_id'),
  capabilitySha256: bytea('capability_sha256'),
  turnCount: bigint('turn_count', { mode: 'bigint' }).notNull().default(0n),
  /** Admission timeouts in a row that put the session back in the queue (migration `0049`). */
  startupTimeouts: integer('startup_timeouts').notNull().default(0),
  queuedSince: timestamp('queued_since', { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
})

export const agentSessionOutbox = pgTable(
  'agent_session_outbox',
  {
    sessionId: uuid('session_id').notNull(),
    seq: bigint({ mode: 'bigint' }).notNull(),
    kind: text().$type<SessionOutboxItemDto['kind']>().notNull(),
    payload: jsonb().$type<SessionOutboxItemDto['payload']>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.seq] })],
)

export const agentSessionInbox = pgTable('agent_session_inbox', {
  id: uuid().primaryKey(),
  sessionLineageId: uuid('session_lineage_id').notNull(),
  seq: bigint({ mode: 'bigint' }).notNull(),
  kind: text().$type<SessionInboxItemDto['kind']>().notNull(),
  payload: jsonb().$type<SessionInboxItemDto['payload']>().notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  actorId: uuid('actor_id'),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
})

export const agentSessionCursors = pgTable('agent_session_cursor', {
  sessionLineageId: uuid('session_lineage_id').primaryKey(),
  ackedSeq: bigint('acked_seq', { mode: 'bigint' }).notNull().default(0n),
  ackedAt: timestamp('acked_at', { withTimezone: true }),
})

/** One cursor advance: the inbox sequences in (from_seq, to_seq] it acknowledged, and when. */
export const agentSessionAcks = pgTable(
  'agent_session_ack',
  {
    sessionLineageId: uuid('session_lineage_id').notNull(),
    fromSeq: bigint('from_seq', { mode: 'bigint' }).notNull(),
    toSeq: bigint('to_seq', { mode: 'bigint' }).notNull(),
    /** Null for the baseline of a cursor acknowledged before advances were logged. */
    ackedAt: timestamp('acked_at', { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.sessionLineageId, table.toSeq] })],
)

export const agentSlots = pgTable(
  'agent_slot',
  {
    actorId: uuid('actor_id').notNull(),
    slotIndex: smallint('slot_index').notNull(),
    attemptId: uuid('attempt_id'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    /** The turn holding the slot, and what it may have started outside its worker. */
    turn: bigint('turn', { mode: 'bigint' }),
    turnChild: text('turn_child').$type<TurnChildKind>(),
    /** For a VM turn, the exact command sent to the guest. */
    vmCommand: text('vm_command'),
  },
  (table) => [primaryKey({ columns: [table.actorId, table.slotIndex] })],
)

/** A batch whose agent sessions start no new work until resumed. */
export const agentBatchPauses = pgTable('agent_batch_pause', {
  batchId: uuid('batch_id').primaryKey(),
  actorId: uuid('actor_id').notNull(),
  pausedAt: timestamp('paused_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * A settled turn's redacted raw output; written after settlement, swept after 14 days.
 * @planned task 5.2 the capture-agent-raw-output API reads select through it
 */
export const agentSessionRawOutput = pgTable(
  'agent_session_raw_output',
  {
    /** No foreign key, so a store never locks the session's row; the insert checks it exists. */
    attemptId: uuid('attempt_id').notNull(),
    turnCount: bigint('turn_count', { mode: 'bigint' }).notNull(),
    provider: text('provider').notNull(),
    settledState: text('settled_state').$type<SessionStateDto>().notNull(),
    /** Totals and flags, serialized; parsed by reads. */
    meta: text('meta').notNull(),
    /** The redacted stdout and stderr, serialized; never logged. */
    capture: text('capture').notNull(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.attemptId, table.turnCount] }),
    index('agent_session_raw_output_captured_at').on(table.capturedAt),
  ],
)

/** Opaque identifiers only. The guest owns all credential material. */
function credentialKindColumns() {
  return {
    provider: text().$type<AgentSelectionDto['provider']>().notNull(),
    authentication: text().$type<AgentSelectionDto['authentication']>().notNull(),
  }
}

const credentialTime = (name: string) => timestamp(name, { withTimezone: true, precision: 3 })

export const agentCredentialHolds = pgTable('agent_credential_hold', {
  ...credentialKindColumns(),
  versionId: text('version_id').primaryKey(),
  checkedAt: credentialTime('checked_at').notNull(),
  expiresAt: credentialTime('expires_at').notNull(),
  checked: text().notNull(),
  modelCount: integer('model_count'),
  state: text().notNull(),
  changedAt: credentialTime('changed_at').notNull(),
  expired: boolean().notNull().default(false),
})

export const agentCredentialsInUse = pgTable(
  'agent_credential_in_use',
  {
    ...credentialKindColumns(),
    versionId: text('version_id'),
    changedAt: credentialTime('changed_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.provider, table.authentication] })],
)

export const agentObservedDefaults = pgTable(
  'agent_credential_observed_default',
  {
    ...credentialKindColumns(),
    versionId: text('version_id'),
    epoch: text().notNull(),
    generation: bigint({ mode: 'bigint' }).notNull(),
    requestOrder: bigint('request_order', { mode: 'bigint' }).notNull(),
    observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.provider, table.authentication] })],
)

export const agentAttemptCredentials = pgTable(
  'agent_attempt_credential',
  {
    ...credentialKindColumns(),
    actorId: uuid('actor_id').notNull(),
    targetId: uuid('target_id').notNull(),
    targetContextId: uuid('target_context_id').notNull(),
    attemptId: uuid('attempt_id').notNull(),
    turnCount: bigint('turn_count', { mode: 'bigint' }).notNull(),
    versionId: text('version_id'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    outcome: text('outcome'),
    outcomeAt: timestamp('outcome_at', { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.attemptId, table.turnCount] })],
)

export const agentVmModelCatalog = pgTable(
  'agent_vm_model_catalog',
  {
    ...credentialKindColumns(),
    versionId: text('version_id').notNull(),
    models: jsonb(),
    cliVersion: text('cli_version'),
    source: text(),
    readAt: credentialTime('read_at'),
    attemptedAt: credentialTime('attempted_at'),
    failure: text(),
    readingSince: credentialTime('reading_since'),
    readSeq: bigint('read_seq', { mode: 'bigint' }).notNull().default(0n),
    refreshRequestedAt: credentialTime('refresh_requested_at'),
  },
  (table) => [primaryKey({ columns: [table.provider, table.authentication, table.versionId] })],
)

export const agentTokenCheck = pgTable('agent_token_check', {
  singleton: boolean().primaryKey(),
  versionId: text('version_id').notNull(),
  requestOrder: bigint('request_order', { mode: 'bigint' }).notNull(),
  result: text().notNull(),
})
