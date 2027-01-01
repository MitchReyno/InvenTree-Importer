import {
  bigint,
  boolean,
  customType,
  jsonb,
  pgTable,
  pgView,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import type {
  ProcessingQuestionDto,
  CategoryCheckDto,
  ProcessingRelianceDto,
  ProcessingStateDto,
} from '@invimport/contracts'

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' })

// Reviewed migration SQL owns constraints, lineage, cycles and triggers; these are driver row types.
export const processingProfileRecords = pgTable('processing_profile', {
  id: text().primaryKey(),
  qualification: text().$type<'fixture_only' | 'native_unverified'>().notNull(),
  handlerVersion: text('handler_version').notNull(),
  instructionBytes: bytea('instruction_bytes').notNull(),
  instructionDigest: bytea('instruction_digest').notNull(),
  toolProfileVersion: text('tool_profile_version').notNull(),
})

export const processingInputs = pgTable('processing_input', {
  id: uuid().primaryKey(),
  batchId: uuid('batch_id').notNull(),
  parentId: uuid('parent_id'),
  captureRevision: bigint('capture_revision', { mode: 'bigint' }).notNull(),
  manifestBytes: bytea('manifest_bytes').notNull(),
  manifestDigest: bytea('manifest_digest').notNull(),
})

export const processingJobs = pgTable('processing_job', {
  id: uuid().primaryKey(),
  batchId: uuid('batch_id').notNull(),
  // Only the session profiles' batch-level Examine job has a null subject; its reads arrive
  // with the lead session, so subject jobs keep this narrower row type until then.
  /** Null only for the batch-level Examine lead job. */
  subjectId: uuid('subject_id'),
  stage: text().$type<'examine' | 'research' | 'images'>().notNull(),
  revision: bigint({ mode: 'bigint' }).notNull().default(1n),
  /** Null only for a lot job waiting unclaimed, and the ends reached from there. */
  currentAttemptId: uuid('current_attempt_id'),
  state: text().$type<ProcessingStateDto>().notNull(),
  unclaimedSince: timestamp('unclaimed_since', { withTimezone: true }),
})

export const processingAttempts = pgTable('processing_attempt', {
  id: uuid().primaryKey(),
  batchId: uuid('batch_id').notNull(),
  jobId: uuid('job_id').notNull(),
  number: bigint({ mode: 'bigint' }).notNull(),
  inputId: uuid('input_id').notNull(),
  profileId: text('profile_id').notNull(),
  commandId: uuid('command_id').notNull(),
  channelDigest: bytea('channel_digest').notNull(),
  state: text().$type<ProcessingStateDto>().notNull(),
  lastSequence: bigint('last_sequence', { mode: 'bigint' }).notNull().default(0n),
})

/** Which lot jobs an attempt holds (migration 0062): one for every attempt, N for a lot group. */
export const processingAttemptLots = pgTable('processing_attempt_lot', {
  attemptId: uuid('attempt_id').notNull(),
  jobId: uuid('job_id').notNull(),
  inputId: uuid('input_id').notNull(),
  state: text().$type<'active' | 'released' | 'finished' | 'cancelled' | 'failed'>().notNull(),
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
})

/** One row per lot job's work (migration 0062's view): every per-lot reader takes its input here. */
export const processingLotWork = pgView('processing_lot_work', {
  jobId: uuid('job_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  lotId: uuid('lot_id'),
  stage: text().notNull(),
  attemptId: uuid('attempt_id'),
  attemptState: text('attempt_state').$type<ProcessingStateDto>(),
  membershipState: text('membership_state'),
  inputId: uuid('input_id'),
  groupLineageId: uuid('group_lineage_id'),
  sessionLineageId: uuid('session_lineage_id').notNull(),
}).existing()

/** The actor's start, cancel and Start fresh lock; a row never changes. */
export const processingLanes = pgTable('processing_lane', {
  actorId: uuid('actor_id').primaryKey(),
})

export const processingMessages = pgTable('processing_message', {
  id: uuid().primaryKey(),
  attemptId: uuid('attempt_id').notNull(),
  sequence: bigint({ mode: 'bigint' }).notNull(),
  envelopeBytes: bytea('envelope_bytes').notNull(),
  envelopeDigest: bytea('envelope_digest').notNull(),
  disposition: text().$type<'accepted' | 'stale'>().notNull(),
})

export const processingProposals = pgTable('processing_proposal', {
  id: uuid().primaryKey(),
  attemptId: uuid('attempt_id').notNull(),
  messageId: uuid('message_id').notNull(),
  valueBytes: bytea('value_bytes').notNull(),
  valueDigest: bytea('value_digest').notNull(),
  /** Session proposals only: a projection of the retained value's `relies_on`. */
  reliesOn: jsonb('relies_on').$type<ProcessingRelianceDto>(),
  /** Research's new category only: what its InvenTree searches had established when published. */
  categoryCheck: text('category_check').$type<CategoryCheckDto>(),
  /** Research's suggested tags only: the same for each, in their order. */
  tagChecks: text('tag_checks').array().$type<CategoryCheckDto[]>(),
})

/** Each source a proposal names, as `proposalLinks` gives them. */
export const processingProposalLinks = pgTable('processing_proposal_link', {
  proposalId: uuid('proposal_id').notNull(),
  relation: text().$type<'relied' | 'cited' | 'marked'>().notNull(),
  kind: text()
    .$type<
      | 'evidence_observation'
      | 'media_version'
      | 'note'
      | 'inbox_item'
      | 'proposal'
      | 'observation_set'
    >()
    .notNull(),
  /** The id the source names; an observation set is named by its lot. */
  sourceId: uuid('source_id').notNull(),
  /** An observation set's version; null for every other kind. */
  version: bigint({ mode: 'bigint' }),
})

export const processingProposalStale = pgTable('processing_proposal_stale', {
  proposalId: uuid('proposal_id').primaryKey(),
  reason: text()
    .$type<
      | 'source_superseded'
      | 'evidence_removed'
      | 'answer_received'
      | 'operator_correction'
      | 'lot_regrouped'
      | 'subject_retired'
    >()
    .notNull(),
  supersedingEventId: uuid('superseding_event_id'),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
})

export const processingQuestions = pgTable('processing_question', {
  id: uuid().primaryKey(),
  batchId: uuid('batch_id').notNull(),
  jobId: uuid('job_id').notNull(),
  attemptId: uuid('attempt_id').notNull(),
  messageId: uuid('message_id').notNull(),
  inputId: uuid('input_id').notNull(),
  revision: bigint({ mode: 'bigint' }).notNull().default(1n),
  state: text().$type<ProcessingQuestionDto['state']>().notNull(),
  specBytes: bytea('spec_bytes').notNull(),
  specDigest: bytea('spec_digest').notNull(),
  askedAt: timestamp('asked_at', { withTimezone: true, precision: 3 }).defaultNow(),
  /** The asking session needs the answer before the lot is approved; `state` says if it blocks. */
  blocksApproval: boolean('blocks_approval').notNull().default(false),
  /** The lot's identity revision when it was asked. */
  identityRevision: bigint('identity_revision', { mode: 'bigint' }),
})

export const processingAnswers = pgTable('processing_answer', {
  id: uuid().primaryKey(),
  jobId: uuid('job_id').notNull(),
  questionId: uuid('question_id').notNull(),
  actorId: uuid('actor_id').notNull(),
  valueBytes: bytea('value_bytes').notNull(),
  valueDigest: bytea('value_digest').notNull(),
  continuationAttemptId: uuid('continuation_attempt_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  /** Session answers only: the capture revision their receipt returned. */
  captureRevision: bigint('capture_revision', { mode: 'bigint' }),
})
