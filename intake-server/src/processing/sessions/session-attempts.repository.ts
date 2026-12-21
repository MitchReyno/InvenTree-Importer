import {
  FIELD_QUESTION_PROJECTION_BYTES,
  MATERIAL_FACTS,
  MAX_ANSWER_SUMMARY_BYTES,
} from '@invimport/contracts'
import { and, asc, desc, eq, getTableColumns, inArray, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { matchHolds } from '#/processing/match/held.repository.ts'
import { FIGURE_PROJECTION_BYTES, RESULT_PROJECTION_BYTES } from '#/processing/model.ts'
import {
  processingAttemptLots,
  processingAttempts,
  processingInputs,
  processingJobs,
  processingMessages,
  processingProposals,
  processingQuestions,
} from '#/processing/schema.ts'

/**
 * Whether job `j` holds a session attempt of the account in parameters $3–$5 (actor, target and
 * target context): an `agent_session` row alone doesn't prove it, since the earlier native runner
 * writes one without a session state.
 */
export const HAS_SESSION_HISTORY = `EXISTS (
          SELECT 1 FROM public.processing_attempt_lot m
            JOIN public.processing_attempt a ON a.id=m.attempt_id
            JOIN public.command c ON c.id=a.command_id
            JOIN public.agent_session s ON s.attempt_id=a.id
           WHERE m.job_id=j.id AND s.session_state IS NOT NULL
             AND c.actor_id=$3 AND c.target_id=$4 AND c.target_context_id=$5)`

export function selectNativeAttemptState(pool: Pool, id: string) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({ state: processingAttempts.state })
      .from(processingAttempts)
      .where(eq(processingAttempts.id, id)),
  )
}

export function selectAttemptInput(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ bytes: processingInputs.manifestBytes, digest: processingInputs.manifestDigest })
      .from(processingAttempts)
      .innerJoin(processingInputs, eq(processingInputs.id, processingAttempts.inputId))
      .where(eq(processingAttempts.id, id)),
  )
}

export function selectLotGroupMembers(client: PoolClient, attemptIds: readonly string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        attemptId: processingAttemptLots.attemptId,
        jobId: processingAttemptLots.jobId,
        lotId: processingJobs.subjectId,
        state: processingJobs.state,
        membership: processingAttemptLots.state,
        // A lot that has left the group is no longer this session's to wait on.
        held: sql<boolean>`(${processingAttemptLots.state} = 'active' AND ${matchHolds(queryDatabase(client))})`,
        current: sql<boolean>`(${processingJobs.currentAttemptId} IS NOT DISTINCT FROM ${processingAttemptLots.attemptId})`,
      })
      .from(processingAttemptLots)
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttemptLots.jobId))
      .where(
        and(
          inArray(processingAttemptLots.attemptId, [...attemptIds]),
          sql`EXISTS (SELECT 1 FROM public.processing_lot_group g
                       WHERE g.attempt_id = ${processingAttemptLots.attemptId})`,
        ),
      )
      .orderBy(
        desc(sql`${processingAttemptLots.jobId} = (SELECT a.job_id FROM public.processing_attempt a
                                                    WHERE a.id = ${processingAttemptLots.attemptId})`),
        asc(processingAttemptLots.joinedAt),
        asc(processingAttemptLots.jobId),
      ),
  )
}

export function selectAttemptJobId(client: PoolClient, attemptId: string) {
  return client.query<{ job_id: string }>(
    'SELECT job_id FROM public.processing_attempt WHERE id=$1',
    [attemptId],
  )
}

export function selectAttemptJob(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ jobId: processingAttempts.jobId })
      .from(processingAttempts)
      .where(eq(processingAttempts.id, id)),
  )
}

export function shareAttemptState(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ state: processingAttempts.state })
      .from(processingAttempts)
      .where(eq(processingAttempts.id, id))
      .for('share'),
  )
}

export function selectProposalJobId(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      // A lot group's proposal belongs to the lot it names, not the attempt's anchor.
      .select({ jobId: sql<string>`public.processing_proposal_job(${processingProposals.id})` })
      .from(processingProposals)
      .where(eq(processingProposals.id, id)),
  )
}

export function selectAttemptLastSequence(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ lastSequence: processingAttempts.lastSequence })
      .from(processingAttempts)
      .where(eq(processingAttempts.id, id)),
  )
}

export function selectRunningCurrentAttempt(client: PoolClient, foundAttemptId: string) {
  return client.query(
    `SELECT 1 FROM public.processing_job j
         JOIN public.processing_attempt a ON a.id=j.current_attempt_id
         WHERE a.id=$1 AND a.state='running' LIMIT 1`,
    [foundAttemptId],
  )
}

export function selectBatchResultBytes(client: PoolClient, principalBatchId: string) {
  return client.query<{ bytes: string }>(
    `SELECT (COALESCE((SELECT sum(octet_length(p.value_bytes)+${RESULT_PROJECTION_BYTES}) FROM public.processing_proposal p
        JOIN public.processing_attempt a ON a.id=p.attempt_id WHERE a.batch_id=$1),0)
      + COALESCE((SELECT sum(octet_length(q.spec_bytes)+${RESULT_PROJECTION_BYTES}+${MAX_ANSWER_SUMMARY_BYTES}) FROM public.processing_question q
        WHERE q.batch_id=$1),0)
      + COALESCE((SELECT count(*)*${FIGURE_PROJECTION_BYTES} FROM public.processing_question_figure f
        WHERE f.batch_id=$1),0)
      + COALESCE((SELECT count(*)*${FIGURE_PROJECTION_BYTES} FROM public.processing_proposal_figure f
        WHERE f.batch_id=$1),0)
      + COALESCE((SELECT count(*)*${FIELD_QUESTION_PROJECTION_BYTES} FROM public.processing_proposal p
        JOIN public.processing_attempt a ON a.id=p.attempt_id
        CROSS JOIN LATERAL (SELECT convert_from(p.value_bytes, 'UTF8')::jsonb AS v) j
        CROSS JOIN LATERAL jsonb_each(CASE
          WHEN j.v->>'schema_version'='examine-facts/1' THEN j.v - 'schema_version'
          WHEN j.v->>'schema_version'='examine-identity/2' AND jsonb_typeof(j.v->'questions')='object'
            THEN j.v->'questions'
          ELSE '{}'::jsonb END) f
        WHERE a.batch_id=$1 AND (
          (j.v->>'schema_version'='examine-identity/2')
          OR (f.key = ANY($2::text[]) AND jsonb_typeof(f.value)='object' AND f.value ? 'question'))),0)
      )::text AS bytes`,
    // Each field with question material, counted as `questionMaterialCount` counts it.
    [principalBatchId, [...MATERIAL_FACTS]],
  )
}

export function selectBatchQuestionsById(
  client: PoolClient,
  contextBatchId: string,
  ids: Set<string>,
) {
  return client.query<{
    id: string
    attempt_id: string
    job_id: string
    job_subject_id: string | null
    job_current_attempt_id: string
    command_id: string
    state: string
    manifest_digest: Buffer
    spec_bytes: Buffer
    spec_digest: Buffer
    envelope_bytes: Buffer
    envelope_digest: Buffer
    disposition: string
  }>(
    `SELECT q.id, q.attempt_id, q.job_id, j.subject_id AS job_subject_id,
            j.current_attempt_id AS job_current_attempt_id, a.command_id, q.state,
            i.manifest_digest, q.spec_bytes, q.spec_digest, m.envelope_bytes, m.envelope_digest,
            m.disposition
       FROM public.processing_question q
       JOIN public.processing_job j ON j.id=q.job_id
       JOIN public.processing_attempt a ON a.id=q.attempt_id
       JOIN public.processing_input i ON i.id=q.input_id
       JOIN public.processing_message m ON m.id=q.message_id
      WHERE q.batch_id=$1 AND j.batch_id=$1 AND q.id = ANY($2::uuid[])`,
    [contextBatchId, [...ids]],
  )
}

export function selectRetainedBatchQuestion(client: PoolClient, batchId: string, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        ...getTableColumns(processingQuestions),
        commandId: processingAttempts.commandId,
        manifestDigest: processingInputs.manifestDigest,
        envelopeBytes: processingMessages.envelopeBytes,
        envelopeDigest: processingMessages.envelopeDigest,
        disposition: processingMessages.disposition,
      })
      .from(processingQuestions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, processingQuestions.attemptId))
      .innerJoin(processingInputs, eq(processingInputs.id, processingQuestions.inputId))
      .innerJoin(processingMessages, eq(processingMessages.id, processingQuestions.messageId))
      .where(and(eq(processingQuestions.batchId, batchId), eq(processingQuestions.id, id))),
  )
}

export function selectNextAttemptNumber(client: PoolClient, anchorJobId: string) {
  return client.query<{ next: string }>(
    'SELECT (coalesce(max(number),0)+1)::text AS next FROM public.processing_attempt WHERE job_id=$1',
    [anchorJobId],
  )
}

export function lockJobAndSessionAttempt(client: PoolClient, jobId: string, batchId: string) {
  return client.query<{
    revision: string
    current_attempt_id: string
    number: string
    input_id: string
    grouped: boolean
    membership_state: string | null
    session_state: string
  }>(
    `SELECT j.revision,j.current_attempt_id,a.number,w.input_id,s.session_state,
                w.group_lineage_id IS NOT NULL AS grouped, w.membership_state
         FROM processing_job j JOIN processing_lot_work w ON w.job_id=j.id
         JOIN processing_attempt a ON a.id=w.attempt_id
         JOIN agent_session s ON s.attempt_id=a.id
         WHERE j.id=$1 AND j.batch_id=$2 FOR UPDATE OF j,a`,
    [jobId, batchId],
  )
}

/** Every lot that shared a session with job `$1`. */
export const SESSION_PEER_LOTS = `SELECT p.job_id FROM public.processing_attempt_lot p
         WHERE p.attempt_id IN (SELECT s.attempt_id FROM public.processing_attempt_lot s WHERE s.job_id=$1)`
