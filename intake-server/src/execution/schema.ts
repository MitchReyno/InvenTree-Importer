import {
  pgTable,
  uuid,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  customType,
  primaryKey,
} from 'drizzle-orm/pg-core'
import type { CatalogueDraftKind } from '@invimport/contracts'
import type { RecordFileModel } from './record-files/model.ts'

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })

// Migration 0010 owns composite constraints, immutable triggers and narrow grants.
export const supportedOperations = pgTable(
  'executor_supported_operation',
  {
    runId: uuid('run_id').notNull(),
    operationKey: uuid('operation_key').notNull(),
    partSubjectId: uuid('part_subject_id'),
    kind: text().notNull(),
    specBytes: bytea('spec_bytes').notNull(),
    specDigest: bytea('spec_digest').notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.operationKey] })],
)

/**
 * Migration `released_claims` lets a later run claim what a settled run never made: in this table, the two
 * identity tables and `executor_operation`, `replacesRunId` is the run whose claim a row follows.
 */
export const partTransfers = pgTable(
  'executor_part_transfer',
  {
    targetId: uuid('target_id').notNull(),
    originalKey: uuid('original_key').notNull(),
    partSubjectId: uuid('part_subject_id').notNull(),
    destinationKey: text('destination_key').notNull(),
    versionId: uuid('version_id').notNull(),
    blobDigest: bytea('blob_digest').notNull(),
    runId: uuid('run_id').notNull(),
    operationKey: uuid('operation_key').notNull(),
    artifactKey: uuid('artifact_key').notNull(),
    replacesRunId: uuid('replaces_run_id'),
  },
  (table) => [
    primaryKey({
      columns: [
        table.targetId,
        table.originalKey,
        table.partSubjectId,
        table.destinationKey,
        table.versionId,
        table.blobDigest,
        table.runId,
      ],
    }),
  ],
)

export const partIdentities = pgTable(
  'executor_part_identity',
  {
    targetId: uuid('target_id').notNull(),
    originalKey: uuid('original_key').notNull(),
    partSubjectId: uuid('part_subject_id').notNull(),
    runId: uuid('run_id').notNull(),
    operationKey: uuid('operation_key').notNull(),
    specDigest: bytea('spec_digest').notNull(),
    replacesRunId: uuid('replaces_run_id'),
  },
  (table) => [
    primaryKey({
      columns: [table.targetId, table.originalKey, table.partSubjectId, table.runId],
    }),
  ],
)

/** What a source's draft was created as; `CatalogueDraftKind` has the catalogue drafts. */
export type RecordIdentityKind = 'location' | 'company' | 'purchase_order' | CatalogueDraftKind

export const recordIdentities = pgTable(
  'executor_record_identity',
  {
    targetId: uuid('target_id').notNull(),
    originalKey: uuid('original_key').notNull(),
    draftId: uuid('draft_id').notNull(),
    kind: text().$type<RecordIdentityKind>().notNull(),
    runId: uuid('run_id').notNull(),
    operationKey: uuid('operation_key').notNull(),
    specDigest: bytea('spec_digest').notNull(),
    replacesRunId: uuid('replaces_run_id'),
  },
  (table) => [
    primaryKey({ columns: [table.targetId, table.originalKey, table.draftId, table.runId] }),
  ],
)

export const supportedRecoveries = pgTable('executor_supported_recovery', {
  id: uuid().primaryKey(),
  runId: uuid('run_id').notNull(),
  operationKey: uuid('operation_key').notNull(),
  actorId: uuid('actor_id').notNull(),
  cancelVersion: bigint('cancel_version', { mode: 'bigint' }).notNull(),
  kind: text().$type<SupportedRecoveryKind>().notNull(),
  /** The record `name_record` checks or `keep_as_found` keeps; null for every other kind. */
  remotePk: text('remote_pk'),
  /** The stock items `settle_not_made` rules out; null for every other kind. */
  ruledOutPks: text('ruled_out_pks').array(),
})

/**
 * Migration 0072 adds `resend_link`, a `/4` link's one selected resend; 0073 adds
 * `settle_without_link`, which settles a stuck link without its barcode and sends nothing;
 * 0092 adds `resend_tags`, another send of a lost tags update; 0099 adds the operator's answers
 * for an effect nothing else can settle (`CreateAnswer`), which send nothing; 0117 adds those of a
 * lost receive, issue or completion (`orderRecovery`).
 */
export type SupportedRecoveryKind =
  | 'resume_effect'
  | 'verify_effect'
  | 'resend_link'
  | 'settle_without_link'
  | 'resend_tags'
  | 'name_record'
  | 'settle_not_made'
  | 'keep_as_found'
  | 'resend_receive'
  | 'settle_not_received'
  | 'resend_order_action'
  | 'leave_order_as_is'

export const supportedIntents = pgTable('executor_supported_intent', {
  id: uuid().primaryKey(),
  runId: uuid('run_id').notNull(),
  operationKey: uuid('operation_key').notNull(),
  recoveryId: uuid('recovery_id'),
  kind: text().$type<'read' | 'create' | 'verify'>().notNull(),
  attempt: integer().notNull(),
  requestBytes: bytea('request_bytes').notNull(),
  requestDigest: bytea('request_digest').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  /** Insert order across the run's intents of every kind (migration 0073). */
  sequence: bigint({ mode: 'number' }).generatedAlwaysAsIdentity(),
})

export const supportedResults = pgTable('executor_supported_result', {
  intentId: uuid('intent_id').primaryKey(),
  outcome: text().$type<'response' | 'transport_loss' | 'proven_not_sent'>().notNull(),
  status: integer(),
  responseBytes: bytea('response_bytes'),
  responseDigest: bytea('response_digest'),
  responseSize: bigint('response_size', { mode: 'bigint' }),
})

export const supportedEffects = pgTable('executor_supported_effect', {
  intentId: uuid('intent_id').primaryKey(),
  runId: uuid('run_id').notNull(),
  operationKey: uuid('operation_key').notNull(),
  certainty: text().$type<'none' | 'unknown' | 'confirmed'>().notNull(),
  remotePks: text('remote_pks').array().notNull(),
})

export const supportedAssessments = pgTable('executor_supported_assessment', {
  id: uuid().primaryKey(),
  intentId: uuid('intent_id').notNull(),
  createIntentId: uuid('create_intent_id').notNull(),
  runId: uuid('run_id').notNull(),
  operationKey: uuid('operation_key').notNull(),
  outcome: text().$type<'matches' | 'missing_or_changed' | 'unavailable'>().notNull(),
  metadataIntentId: uuid('metadata_intent_id'),
  verifiedDigest: bytea('verified_digest'),
  observedModelId: text('observed_model_id'),
  remotePk: text('remote_pk').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// Migration 0053: one recorded conflict per `/3` existing-Part write, bound to its re-read.
// Migration 0072 adds a `/4` stock line's key owned before its create, or a link's conflict;
// 0073 adds the run's own key found on an item it never linked, a link settled unlinked, a link
// never sent whose item is gone, and an unknown attachment whose record is gone.
// 0081 adds an unknown Part image or parameter fill whose Part is gone; 0089 an unknown create or
// upload whose own record is gone, which `/5` tags use too; 0092 a `/5` stock item that held other
// tags. 0098 adds what stops a `/5` change to an existing Part; 0099 a lost create the operator
// said made nothing, and a record they kept as it is; `released_claims` an item an earlier run of
// the lot may have made.
export type SupportedConflictReason =
  | 'image_present'
  | 'datasheet_present'
  | 'parameter_present'
  | 'parameter_filled'
  | 'parameter_missing'
  | 'attribution_key_taken'
  | 'attribution_conflict'
  | 'attribution_key_unlinked'
  | 'link_not_attributed'
  | 'attachment_parent_missing'
  | 'link_item_missing'
  | 'part_missing'
  | 'own_record_missing'
  | 'tags_conflict'
  | 'existing_value_changed'
  | 'part_locked'
  | 'parameter_value_refused'
  | 'manufacturer_part_present'
  | 'supplier_part_present'
  | 'company_role_missing'
  | 'part_not_purchaseable'
  | 'create_not_made'
  | 'record_kept_as_found'
  | 'earlier_stock_found'
  | 'order_not_unique'
  | 'order_differs'
  | 'order_status_changed'
  | 'order_line_differs'
  | 'order_line_received'
  | 'order_settings_changed'
  | 'order_left_as_is'
  | 'part_virtual'

export const supportedConflicts = pgTable('executor_supported_conflict', {
  intentId: uuid('intent_id').primaryKey(),
  runId: uuid('run_id').notNull(),
  operationKey: uuid('operation_key').notNull(),
  reason: text().$type<SupportedConflictReason>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export type RecordFileEnd =
  'done' | 'failed' | 'stopped' | 'cancelled' | 'not_settled' | 'unavailable' | 'interrupted'

/** A request to send a round's provenance files; at most one is open. */
export const recordFileRequests = pgTable('executor_record_file_request', {
  id: uuid().primaryKey(),
  sequence: bigint({ mode: 'bigint' }).generatedAlwaysAsIdentity().notNull(),
  runId: uuid('run_id').notNull(),
  actorId: uuid('actor_id'),
  dispatchSequence: bigint('dispatch_sequence', { mode: 'bigint' }).notNull(),
  state: text().$type<'queued' | 'sending' | 'ended'>().notNull().default('queued'),
  endCode: text('end_code').$type<RecordFileEnd>(),
  stopRequested: boolean('stop_requested').notNull().default(false),
  waitCode: text('wait_code'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
})

export const recordFiles = pgTable('executor_record_file', {
  id: uuid().primaryKey(),
  sequence: bigint({ mode: 'bigint' }).generatedAlwaysAsIdentity().notNull(),
  runId: uuid('run_id').notNull(),
  requestId: uuid('request_id').notNull(),
  recordModel: text('record_model').$type<RecordFileModel>().notNull(),
  recordPk: text('record_pk').notNull(),
  outcomesDigest: bytea('outcomes_digest').notNull(),
  followsId: uuid('follows_id'),
  name: text().notNull(),
  comment: text().notNull(),
  fileBytes: bytea('file_bytes').notNull(),
  fileDigest: bytea('file_digest').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export type RecordFileRequestKind = 'read' | 'list' | 'upload' | 'read_back' | 'download'

export const recordFileIntents = pgTable('executor_record_file_intent', {
  id: uuid().primaryKey(),
  sequence: bigint({ mode: 'bigint' }).generatedAlwaysAsIdentity().notNull(),
  fileId: uuid('file_id').notNull(),
  runId: uuid('run_id').notNull(),
  kind: text().$type<RecordFileRequestKind>().notNull(),
  requestBytes: bytea('request_bytes').notNull(),
  requestDigest: bytea('request_digest').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const recordFileResults = pgTable('executor_record_file_result', {
  intentId: uuid('intent_id').primaryKey(),
  outcome: text().$type<'response' | 'transport_loss' | 'proven_not_sent'>().notNull(),
  status: integer(),
  responseBytes: bytea('response_bytes'),
  responseDigest: bytea('response_digest'),
  responseSize: bigint('response_size', { mode: 'bigint' }),
})

export const recordFileChecks = pgTable('executor_record_file_check', {
  intentId: uuid('intent_id').primaryKey(),
  fileId: uuid('file_id').notNull(),
  outcome: text().$type<'attached' | 'changed' | 'record_deleted'>().notNull(),
  remotePk: text('remote_pk'),
})

export const executorDeployments = pgTable('executor_deployment', {
  id: uuid('id').primaryKey(),
  epoch: uuid('epoch').notNull(),
  targetId: uuid('target_id').notNull(),
  contextId: uuid('context_id').notNull(),
  origin: text('origin').notNull(),
  continuity: text('continuity').notNull(),
  build: text('build').notNull(),
  capability: text('capability').notNull(),
})

// Migration 0069 owns the binding to a designated deployment and immutability.
export const deploymentDesignations = pgTable('deployment_designation', {
  deploymentId: uuid('deployment_id').primaryKey(),
  targetId: uuid('target_id').notNull(),
  contextId: uuid('context_id').notNull(),
  kind: text('kind').notNull(),
  label: text('label').notNull(),
  writerUsername: text('writer_username').notNull(),
  writerUserId: text('writer_user_id').notNull(),
  apiVersion: integer('api_version').notNull(),
  designatedAt: timestamp('designated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const executorSources = pgTable(
  'executor_source',
  {
    targetId: uuid('target_id').notNull(),
    sourceId: uuid('source_id').notNull(),
    originalKey: uuid('original_key').notNull(),
  },
  (table) => [primaryKey({ columns: [table.targetId, table.sourceId] })],
)

export const executorGuards = pgTable(
  'executor_guard',
  {
    targetId: uuid('target_id').notNull(),
    originalKey: uuid('original_key').notNull(),
    activeRun: uuid('active_run'),
  },
  (table) => [primaryKey({ columns: [table.targetId, table.originalKey] })],
)

export const executorApprovals = pgTable('executor_approval', {
  id: uuid('id').primaryKey(),
  preparationId: uuid('preparation_id').notNull(),
  actorId: uuid('actor_id').notNull(),
  deploymentId: uuid('deployment_id').notNull(),
  targetId: uuid('target_id').notNull(),
  contextId: uuid('context_id').notNull(),
  sourceId: uuid('source_id').notNull(),
  originalKey: uuid('original_key').notNull(),
  planBytes: bytea('plan_bytes').notNull(),
  planDigest: bytea('plan_digest').notNull(),
})

export const executorRuns = pgTable('executor_run', {
  id: uuid('id').primaryKey(),
  approvalId: uuid('approval_id').notNull(),
  commandId: uuid('command_id').notNull(),
  targetId: uuid('target_id').notNull(),
  originalKey: uuid('original_key').notNull(),
})

export const executorOperations = pgTable(
  'executor_operation',
  {
    runId: uuid('run_id').notNull(),
    operationKey: uuid('operation_key').notNull(),
    targetId: uuid('target_id').notNull(),
    originalKey: uuid('original_key').notNull(),
    contributionKey: uuid('contribution_key').notNull(),
    requestBytes: bytea('request_bytes').notNull(),
    requestDigest: bytea('request_digest').notNull(),
    replacesRunId: uuid('replaces_run_id'),
  },
  (table) => [primaryKey({ columns: [table.runId, table.operationKey] })],
)

export const executorCancels = pgTable('executor_cancel', {
  id: bigint('id', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
  runId: uuid('run_id').notNull(),
  actorId: uuid('actor_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const executorRecoveries = pgTable('executor_recovery', {
  id: uuid('id').primaryKey(),
  runId: uuid('run_id').notNull(),
  operationKey: uuid('operation_key').notNull(),
  actorId: uuid('actor_id').notNull(),
  cancelVersion: bigint('cancel_version', { mode: 'bigint' }).notNull(),
  kind: text('kind').notNull(),
})

export const executorIntents = pgTable('executor_intent', {
  id: uuid('id').primaryKey(),
  runId: uuid('run_id').notNull(),
  operationKey: uuid('operation_key').notNull(),
  attempt: integer('attempt').notNull(),
  recoveryId: uuid('recovery_id'),
  kind: text('kind').notNull(),
  requestBytes: bytea('request_bytes').notNull(),
  requestDigest: bytea('request_digest').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const executorResults = pgTable('executor_result', {
  intentId: uuid('intent_id').primaryKey(),
  outcome: text('outcome').notNull(),
  status: integer('status'),
  responseBytes: bytea('response_bytes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const executorEffects = pgTable('executor_effect', {
  intentId: uuid('intent_id').primaryKey(),
  runId: uuid('run_id').notNull(),
  operationKey: uuid('operation_key').notNull(),
  certainty: text('certainty').notNull(),
  remotePk: text('remote_pk'),
})

export const executorVerifications = pgTable('executor_verification', {
  intentId: uuid('intent_id').primaryKey(),
  effectIntentId: uuid('effect_intent_id').notNull(),
  runId: uuid('run_id').notNull(),
  operationKey: uuid('operation_key').notNull(),
  outcome: text('outcome').notNull(),
})

export const executorAttachments = pgTable(
  'executor_attachment',
  {
    runId: uuid('run_id').notNull(),
    artifactKey: uuid('artifact_key').notNull(),
    stockOperationKey: uuid('stock_operation_key').notNull(),
    requestBytes: bytea('request_bytes').notNull(),
    requestDigest: bytea('request_digest').notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.artifactKey] })],
)

export const executorAttachmentRecoveries = pgTable('executor_attachment_recovery', {
  id: uuid('id').primaryKey(),
  runId: uuid('run_id').notNull(),
  artifactKey: uuid('artifact_key').notNull(),
  actorId: uuid('actor_id').notNull(),
  cancelVersion: bigint('cancel_version', { mode: 'bigint' }).notNull(),
  kind: text('kind').$type<'repair_attachment' | 'verify_attachment'>().notNull(),
  createIntentId: uuid('create_intent_id'),
})

export const executorAttachmentIntents = pgTable('executor_attachment_intent', {
  id: uuid().primaryKey(),
  runId: uuid('run_id').notNull(),
  artifactKey: uuid('artifact_key').notNull(),
  attempt: integer().notNull(),
  recoveryId: uuid('recovery_id'),
  kind: text()
    .$type<
      | 'create_attachment'
      | 'get_attachment'
      | 'download_attachment'
      | 'lookup_attachment'
      | 'get_stock'
    >()
    .notNull(),
  requestBytes: bytea('request_bytes').notNull(),
  requestDigest: bytea('request_digest').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const executorAttachmentResults = pgTable('executor_attachment_result', {
  intentId: uuid('intent_id').primaryKey(),
  outcome: text().$type<'response' | 'transport_loss' | 'proven_not_sent'>().notNull(),
  status: integer(),
  responseBytes: bytea('response_bytes'),
  responseDigest: bytea('response_digest'),
  responseSize: bigint('response_size', { mode: 'bigint' }),
  remotePk: text('remote_pk'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const executorAttachmentEffects = pgTable('executor_attachment_effect', {
  intentId: uuid('intent_id').primaryKey(),
  runId: uuid('run_id').notNull(),
  artifactKey: uuid('artifact_key').notNull(),
  certainty: text().$type<'unknown' | 'none'>().notNull(),
  remotePk: text('remote_pk'),
})

export const executorAttachmentVerifications = pgTable('executor_attachment_verification', {
  id: uuid().primaryKey(),
  intentId: uuid('intent_id').notNull(),
  createIntentId: uuid('create_intent_id').notNull(),
  runId: uuid('run_id').notNull(),
  artifactKey: uuid('artifact_key').notNull(),
  outcome: text().$type<'matches' | 'missing_or_changed' | 'unavailable'>().notNull(),
  remotePk: text('remote_pk'),
  verifiedDigest: bytea('verified_digest'),
  observedStockPk: text('observed_stock_pk'),
  observedArtifactKey: uuid('observed_artifact_key'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// Migration 0065: the effects cutover, its recorded switch, the target's claim directory and runs
// retired by it.
export const effectsCutovers = pgTable('executor_effects_cutover', {
  id: uuid().primaryKey(),
  targetId: uuid('target_id').notNull(),
  deploymentId: uuid('deployment_id').notNull(),
  build: text().notNull(),
  actorId: uuid('actor_id').notNull(),
  fencedAt: timestamp('fenced_at', { withTimezone: true }).notNull().defaultNow(),
})

export const effectsSwitches = pgTable('executor_effects_switch', {
  cutoverId: uuid('cutover_id').primaryKey(),
  switchedAt: timestamp('switched_at', { withTimezone: true }).notNull().defaultNow(),
})

export const runRetirements = pgTable('executor_run_retirement', {
  runId: uuid('run_id').primaryKey(),
  cutoverId: uuid('cutover_id').notNull(),
  reason: text().$type<'unattributable_unknown' | 'unverifiable_unknown'>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})
