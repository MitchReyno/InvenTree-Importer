import type { Statements } from '#/db/statements.ts'
import type { CategoryCheckDto, ProcessingQuestionDto } from '@invimport/contracts'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { commands } from '#/db/schema.ts'
import { wakingInboxItem } from '#/agents/tools/inbox.repository.ts'
import { readsStaleSql } from '#/processing/inputs.repository.ts'
import { newestStageOutputSql } from '#/processing/proposals.repository.ts'
import { RELIED_FIELDS } from './attempt-currentness.repository.ts'
import type {
  ImagesProposalRow,
  LotGroupStage,
  LotMember,
  ProposalCurrentnessFacts,
  QueuedLot,
} from '#/processing/model.ts'
import { NEWEST_FOR_LOT } from '#/processing/lot-order.ts'
import { builtOnSql } from '#/processing/proposal-links.repository.ts'
import { processingAttempts, processingJobs } from '#/processing/schema.ts'

export function insertAttempt(client: PoolClient, row: typeof processingAttempts.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingAttempts).values(row))
}

export function selectBatchQuestions(client: PoolClient, snapshotId: string) {
  return client.query<{
    id: string
    job_id: string
    job_subject_id: string | null
    state: 'open' | 'answered' | 'superseded'
    replaced: boolean
    spec_bytes: Buffer
    spec_digest: Buffer
    attempt_id: string
    command_id: string
    manifest_digest: Buffer
    envelope_bytes: Buffer
    envelope_digest: Buffer
    disposition: string
  }>(
    `SELECT q.id,q.job_id,j.subject_id AS job_subject_id,q.state,q.spec_bytes,q.spec_digest,
       q.attempt_id,a.command_id,i.manifest_digest,m.envelope_bytes,m.envelope_digest,m.disposition,
       EXISTS (SELECT 1 FROM public.processing_question_replacement r WHERE r.question_id=q.id) AS replaced
     FROM public.processing_question q
     JOIN public.processing_job j ON j.id=q.job_id
     JOIN public.processing_attempt a ON a.id=q.attempt_id
     JOIN public.processing_input i ON i.id=q.input_id
     JOIN public.processing_message m ON m.id=q.message_id
     WHERE q.batch_id=$1
     ORDER BY q.asked_at ASC NULLS LAST,q.id`,
    [snapshotId],
  )
}

export function updateCancelledAttempt(
  client: PoolClient,
  state: (typeof processingAttempts.$inferInsert)['state'],
  id: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingAttempts)
      .set({ state: state })
      .where(eq(processingAttempts.id, id)),
  )
}

export function selectImagesProposals(client: PoolClient, batchId: string) {
  return client.query<ImagesProposalRow>(
    `SELECT p.id, j.id AS job_id, p.attempt_id, p.value_bytes, p.value_digest, o.created_at
       FROM public.processing_proposal p
       JOIN public.processing_attempt a ON a.id=p.attempt_id
       JOIN public.processing_attempt_lot m ON m.attempt_id=a.id AND m.job_id=public.processing_proposal_job(p.id)
       JOIN public.processing_job j ON j.id=m.job_id
       JOIN public.agent_session_outbox o
         ON o.session_id=p.attempt_id AND o.kind='proposal' AND o.payload->>'proposal_id'=p.id::text
      WHERE j.batch_id=$1 AND j.stage='images'
        AND EXISTS (SELECT 1 FROM public.processing_proposal_image i WHERE i.proposal_id=p.id)
      ORDER BY j.id, m.joined_at DESC, a.number DESC, a.id DESC, o.seq DESC`,
    [batchId],
  )
}

export function selectAttemptNumberAndInput(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        number: processingAttempts.number,
        inputId: processingAttempts.inputId,
      })
      .from(processingAttempts)
      .where(eq(processingAttempts.id, id)),
  )
}

export function selectClaimableJobs(
  client: PoolClient,
  batchId: string,
  stage: 'research' | 'images',
) {
  return client.query<QueuedLot>(
    `SELECT id, subject_id, queue_generation::text AS generation, retry_match, step_instructions,
       (extract(epoch FROM now() - unclaimed_since) * 1000)::double precision AS waited_ms
     FROM public.processing_job j
     WHERE batch_id=$1 AND stage=$2 AND state='unclaimed'
       AND NOT EXISTS (
         SELECT 1 FROM public.agent_slot s
         JOIN public.processing_attempt_lot prior ON prior.attempt_id=s.attempt_id
         JOIN public.processing_attempt a ON a.id=s.attempt_id
         WHERE prior.job_id=j.id AND (
           a.state IN ('failed','cancelled','superseded') OR NOT EXISTS (
             SELECT 1 FROM public.processing_attempt_lot peer
             WHERE peer.attempt_id=s.attempt_id AND peer.state='active'
           )
         )
       )
     ORDER BY unclaimed_since, id`,
    [batchId, stage],
  )
}

export function selectLatestMemberInput(client: PoolClient, jobId: string) {
  return client.query<{ input_id: string }>(
    `SELECT m.input_id FROM public.processing_attempt_lot m JOIN public.processing_attempt a ON a.id=m.attempt_id
     WHERE m.job_id=$1 ORDER BY m.joined_at DESC,a.number DESC,m.attempt_id DESC LIMIT 1`,
    [jobId],
  )
}

export function selectFailedGroups(
  pool: Pool,
  configActorId: string,
  configTargetId: string,
  configTargetContextId: string,
  pairsPerPass: 500,
) {
  return pool.query<{ attempt_id: string; batch_id: string }>(
    `SELECT DISTINCT a.id AS attempt_id, a.batch_id FROM public.processing_attempt a
       JOIN public.processing_attempt_lot m ON m.attempt_id=a.id AND m.state='active'
       JOIN public.processing_job j ON j.id=m.job_id AND j.current_attempt_id=a.id
       JOIN public.capture_batch b ON b.id=a.batch_id
       WHERE a.state='failed' AND NOT b.archived AND j.stage IN ('research','images')
         AND EXISTS (SELECT 1 FROM public.processing_lot_group g WHERE g.attempt_id=a.id)
         AND b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
       ORDER BY 1 LIMIT $4`,
    [configActorId, configTargetId, configTargetContextId, pairsPerPass],
  )
}

/**
 * The lots a failed group had finished whose newest output is no longer in force and that have an unread
 * notice which would wake a session: no message to that session alone, which only Start fresh
 * moves on. With `jobId`, that lot alone.
 */
// TODO(#1638): a notice that leaves the output in force waits here, and nothing shows it.
export function selectNoticedFinishedLots(
  client: Pool | PoolClient,
  binding: { actorId: string; targetId: string; targetContextId: string },
  jobId: string | null = null,
) {
  return executeDatabaseQuery(
    queryDatabase(client).execute<{
      job_id: string
      batch_id: string
      stream_id: string
      lot_id: string
      stage: LotGroupStage
      attempt_id: string
      input_id: string
    }>(
      sql`SELECT j.id AS job_id, j.batch_id, b.stream_id, j.subject_id AS lot_id, j.stage, a.id AS attempt_id,
       m.input_id
     FROM public.processing_job j
     JOIN public.processing_attempt a ON a.id=j.current_attempt_id
     JOIN public.processing_attempt_lot m ON m.attempt_id=a.id AND m.job_id=j.id
     JOIN public.capture_batch b ON b.id=j.batch_id
     WHERE j.state='ready' AND j.stage IN ('research','images')
       AND a.state='failed' AND m.state='finished'
       AND NOT EXISTS (
         SELECT 1 FROM (${sql.raw(newestStageOutputSql('a.id', 'j.subject_id'))}) newest
         WHERE NOT ${sql.raw(readsStaleSql('ARRAY[newest.id]'))})
       AND (${jobId}::uuid IS NULL OR j.id=${jobId}::uuid)
       AND b.actor_id=${binding.actorId}::uuid AND b.target_id=${binding.targetId}::uuid
       AND b.target_context_id=${binding.targetContextId} AND NOT b.archived
       AND NOT EXISTS (SELECT 1 FROM public.agent_batch_pause p WHERE p.batch_id=j.batch_id)
       AND EXISTS (
         SELECT 1 FROM public.agent_session_inbox x
         LEFT JOIN public.agent_session_cursor k ON k.session_lineage_id=x.session_lineage_id
         WHERE x.session_lineage_id=j.id AND x.seq > COALESCE(k.acked_seq,0)
           AND x.expected_attempt_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id=x.id)
           AND ${wakingInboxItem(sql.raw('x'))})
     ORDER BY j.id`,
    ),
  )
}

export function selectAttemptMembers(client: PoolClient, attemptId: string, all: boolean) {
  return client.query<{
    job_id: string
    lot_id: string
    input_id: string
    state: LotMember['state']
  }>(
    `SELECT m.job_id, j.subject_id AS lot_id, m.input_id, m.state
     FROM public.processing_attempt_lot m
     JOIN public.processing_job j ON j.id=m.job_id
     JOIN public.processing_attempt a ON a.id=m.attempt_id
     WHERE m.attempt_id=$1 AND ($2 OR m.state='active')
     ORDER BY (m.job_id=a.job_id) DESC, m.joined_at, m.job_id`, // TODO(#451): one claim's lots tie on joined_at and list by job ID.
    [attemptId, all],
  )
}

export function updateAttemptLastSequence(client: PoolClient, lastSequence: bigint, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingAttempts)
      .set({ lastSequence: lastSequence })
      .where(eq(processingAttempts.id, id)),
  )
}

export function selectActiveBatchIds(
  client: PoolClient,
  activeStates: Set<
    | 'superseded'
    | 'queued'
    | 'unclaimed'
    | 'running'
    | 'waiting_for_user'
    | 'waiting_for_login'
    | 'waiting_for_capacity'
    | 'ready'
    | 'failed'
    | 'cancelled'
    | 'interrupted'
  >,
  actorId: string,
  targetId: string,
  targetContextId: string,
  maxActivityBatches: number,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinct({ batchId: processingJobs.batchId })
      .from(processingJobs)
      .innerJoin(processingAttempts, eq(processingAttempts.id, processingJobs.currentAttemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .where(
        and(
          inArray(processingJobs.state, [...activeStates]),
          eq(commands.actorId, actorId),
          eq(commands.targetId, targetId),
          eq(commands.targetContextId, targetContextId),
        ),
      )
      .orderBy(processingJobs.batchId)
      .limit(maxActivityBatches),
  )
}

/**
 * Everything these jobs' sessions published, newest first: by the attempt that took the lot last,
 * then by message. A batch's results are bounded in bytes when they are published, so each job's
 * are read whole and the caller chooses before it applies a limit.
 */
export function selectProposalsByJob(client: PoolClient, chunk: string[]) {
  return client.query<{
    id: string
    attempt_id: string
    message_id: string
    value_bytes: Buffer
    value_digest: Buffer
    category_check: CategoryCheckDto | null
    tag_checks: CategoryCheckDto[] | null
    job_id: string
    command_id: string
    input_id: string
    manifest_digest: Buffer
    envelope_bytes: Buffer
    envelope_digest: Buffer
    disposition: string
    kept_from: string | null
    kept_under: string | null
    patch_bytes: Buffer | null
  }>(
    `SELECT p.id, p.attempt_id, p.message_id, p.value_bytes, p.value_digest, p.category_check,
            p.tag_checks, member.job_id, a.command_id, i.id AS input_id, i.manifest_digest,
            m.envelope_bytes, m.envelope_digest, m.disposition,
            k.kept_from, pm.identity_revision::text AS kept_under, k.patch_bytes
       FROM public.processing_proposal p
       JOIN public.processing_attempt a ON a.id = p.attempt_id
       JOIN public.processing_attempt_lot member
         ON member.attempt_id = a.id AND member.job_id = public.processing_proposal_job(p.id)
       JOIN public.processing_input i ON i.id = member.input_id
       JOIN public.processing_message m ON m.id = p.message_id
       LEFT JOIN public.processing_proposal_kept k ON k.proposal_id = p.id
       LEFT JOIN public.processing_proposal_match pm ON pm.proposal_id = k.proposal_id
      WHERE member.job_id = ANY($1::uuid[])
      ORDER BY member.job_id, ${NEWEST_FOR_LOT}`,
    [chunk],
  )
}

export function selectQuestionsByJob(client: PoolClient, chunk: string[], perJobCap: number) {
  return client.query<{
    id: string
    batch_id: string
    job_id: string
    attempt_id: string
    message_id: string
    input_id: string
    revision: string
    state: ProcessingQuestionDto['state']
    spec_bytes: Buffer
    spec_digest: Buffer
    asked_at: Date | null
    blocks_approval: boolean
    identity_revision: string | null
    command_id: string
    manifest_digest: Buffer
    envelope_bytes: Buffer
    envelope_digest: Buffer
    disposition: string
  }>(
    `WITH ranked AS (
         SELECT
           q.id, q.batch_id, q.job_id, q.attempt_id, q.message_id, q.input_id,
           q.revision, q.state, q.spec_bytes, q.spec_digest, q.asked_at,
           q.blocks_approval, q.identity_revision,
           a.command_id,
           i.manifest_digest,
           m.envelope_bytes, m.envelope_digest, m.disposition,
           ROW_NUMBER() OVER (PARTITION BY q.job_id ORDER BY q.asked_at ASC NULLS LAST, q.id) AS rn
         FROM public.processing_question q
         INNER JOIN public.processing_attempt a ON a.id = q.attempt_id
         INNER JOIN public.processing_input i ON i.id = q.input_id
         INNER JOIN public.processing_message m ON m.id = q.message_id
         WHERE q.job_id = ANY($1::uuid[])
       )
       SELECT id, batch_id, job_id, attempt_id, message_id, input_id,
              revision, state, spec_bytes, spec_digest, asked_at, blocks_approval, identity_revision,
              command_id, manifest_digest, envelope_bytes, envelope_digest, disposition
       FROM ranked
       WHERE rn <= $2
       ORDER BY job_id, rn`,
    [chunk, perJobCap],
  )
}

export function selectProposalCurrentnessFacts(
  client: PoolClient,
  batchId: string,
  value: string[] | null,
) {
  return client.query<{
    id: string
    stale: ProposalCurrentnessFacts['stale']
    provisional_question_ids: string[]
  }>(
    `SELECT p.id, s.reason AS stale,
       ARRAY(
         SELECT q.id FROM public.processing_question q JOIN public.processing_job qj ON qj.id=q.job_id
         WHERE q.batch_id=$1 AND q.state='open' AND q.attempt_id=qj.current_attempt_id
           AND (convert_from(q.spec_bytes,'UTF8')::jsonb->'fields')
               ?| (ARRAY(SELECT jsonb_array_elements_text(${RELIED_FIELDS}))
                 || CASE WHEN p.relies_on->'values' @> '[{"field":"quantity"}]'
                    THEN ARRAY['quantity'] ELSE '{}'::text[] END)
           AND COALESCE((convert_from(q.spec_bytes,'UTF8')::jsonb->>'subject_id')::uuid, qj.subject_id)
               = COALESCE(j.subject_id, (convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id')::uuid)
         ORDER BY q.id
       ) AS provisional_question_ids
     FROM public.processing_proposal p
     JOIN public.processing_attempt a ON a.id=p.attempt_id
     JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
     LEFT JOIN public.processing_proposal_stale s ON s.proposal_id=p.id
     WHERE j.batch_id=$1 AND p.relies_on IS NOT NULL
       AND ($2::uuid[] IS NULL OR p.id = ANY($2::uuid[]))`,
    [batchId, value],
  )
}

export function selectProposalsMovedOnMatch(client: PoolClient, batchId: string) {
  return client.query<{ id: string }>(
    `WITH RECURSIVE ${builtOnSql(
      `SELECT pm.proposal_id AS id FROM public.processing_proposal_match pm
       JOIN public.processing_match m ON m.lot_id=pm.lot_id
       WHERE m.batch_id=$1 AND (m.outcome_revision IS DISTINCT FROM pm.outcome_revision
         OR m.identity_revision IS DISTINCT FROM pm.identity_revision
         OR public.processing_match_binding(pm.lot_id) IS DISTINCT FROM pm.binding)`,
      { throughStale: true },
    )}
     SELECT id FROM built`,
    [batchId],
  )
}

export function selectLeadInput(client: PoolClient, batchId: string) {
  return client.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
    `SELECT i.manifest_bytes,i.manifest_digest FROM public.processing_job j
     JOIN public.processing_attempt a ON a.id=j.current_attempt_id
     JOIN public.processing_input i ON i.id=a.input_id
     WHERE j.batch_id=$1 AND j.stage='examine'`,
    [batchId],
  )
}

/**
 * The input of one of the batch's sessions: the lead's when it has one, or else a lot's. An earlier
 * session's while every lot waits, since what it found still counts.
 */
export function selectBatchInput(client: PoolClient, batchId: string) {
  return client.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
    `SELECT i.manifest_bytes,i.manifest_digest FROM public.processing_job j
     JOIN public.processing_attempt a ON a.job_id=j.id
     JOIN public.processing_input i ON i.id=a.input_id
     WHERE j.batch_id=$1
     ORDER BY (j.stage='examine') DESC,
       EXISTS (SELECT 1 FROM public.processing_job c WHERE c.current_attempt_id=a.id) DESC,
       j.id, a.number DESC, a.id
     LIMIT 1`,
    [batchId],
  )
}

export function selectJobsHoldingSlots(client: PoolClient, jobIds: readonly string[]) {
  return client.query<{ job_id: string }>(
    `SELECT DISTINCT a.job_id
       FROM public.agent_slot s
       JOIN public.processing_attempt a ON a.id=s.attempt_id
      WHERE a.job_id=ANY($1::uuid[])
        AND NOT EXISTS (SELECT 1 FROM public.processing_lot_group g WHERE g.attempt_id=a.id)`,
    [jobIds],
  )
}

/** Which of these attempts belong to the batch. */
export function selectAttemptsOfBatch(
  db: Statements,
  batchId: string,
  attemptIds: readonly string[],
) {
  return db.query<{ id: string }>(
    'SELECT id FROM public.processing_attempt WHERE batch_id=$1 AND id=ANY($2::uuid[])',
    [batchId, attemptIds],
  )
}
