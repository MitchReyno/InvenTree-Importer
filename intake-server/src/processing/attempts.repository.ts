import { and, eq, getTableColumns, inArray, notInArray } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'

import type { ProcessingQuestionDto } from '@invimport/contracts'

import { agentSessions } from '#/agents/schema.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { commands } from '#/db/schema.ts'

import { jobColumns } from './attempt-state.repository.ts'
import type {
  DeliveryRow,
  ImagesProposalRow,
  LotMember,
  ProposalCurrentnessFacts,
  QueuedLot,
} from './model.ts'
import {
  processingAttempts,
  processingInputs,
  processingJobs,
  processingMessages,
  processingProfileRecords,
  processingQuestions,
} from './schema.ts'

export function selectAnswerDeliveries(client: PoolClient, jobIds: readonly string[]) {
  return client.query<DeliveryRow>(
    `SELECT substr(i.idempotency_key, 8) AS question_id, i.seq::text,
            c.acked_seq::text, k.acked_at
       FROM public.agent_session_inbox i
       LEFT JOIN public.agent_session_cursor c ON c.session_lineage_id=i.session_lineage_id
       LEFT JOIN public.agent_session_ack k ON k.session_lineage_id=i.session_lineage_id
            AND k.from_seq < i.seq AND i.seq <= k.to_seq
      WHERE i.session_lineage_id=ANY($1::uuid[]) AND i.kind='answer'
        AND i.idempotency_key LIKE 'answer:%'`,
    [[...jobIds]],
  )
}

export function selectAttemptProfileId(client: PoolClient, batchId: string, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ profileId: processingAttempts.profileId })
      .from(processingAttempts)
      .where(and(eq(processingAttempts.batchId, batchId), eq(processingAttempts.id, id))),
  )
}

export function insertAttempt(client: PoolClient, row: typeof processingAttempts.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingAttempts).values(row))
}

// Carry-overs on the agents module's `agent_session`, kept as they were until its owner PR.
export function insertNativeSession(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(queryDatabase(client).insert(agentSessions).values({ attemptId }))
}

export function insertJobSession(client: PoolClient, attemptId: string, job: { id: string }) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .insert(agentSessions)
      .values({ attemptId, sessionState: 'queued', sessionLineageId: job.id }),
  )
}

export function insertLineageSession(client: PoolClient, attemptId: string, lineageId: string) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .insert(agentSessions)
      .values({ attemptId, sessionState: 'queued', sessionLineageId: lineageId }),
  )
}

export function selectAttemptAuthority(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        ...getTableColumns(processingAttempts),
        manifestBytes: processingInputs.manifestBytes,
        manifestDigest: processingInputs.manifestDigest,
        captureRevision: processingInputs.captureRevision,
        payloadBytes: commands.payloadBytes,
        payloadDigest: commands.payloadDigest,
        actorId: commands.actorId,
        targetId: commands.targetId,
        targetContextId: commands.targetContextId,
        handlerVersion: commands.handlerVersion,
        workflowId: commands.workflowId,
        queueName: commands.queueName,
        kind: commands.kind,
        instructionBytes: processingProfileRecords.instructionBytes,
        instructionDigest: processingProfileRecords.instructionDigest,
        toolProfileVersion: processingProfileRecords.toolProfileVersion,
        subjectId: processingJobs.subjectId,
        stage: processingJobs.stage,
        currentAttemptId: processingJobs.currentAttemptId,
        jobState: processingJobs.state,
      })
      .from(processingAttempts)
      .innerJoin(processingInputs, eq(processingInputs.id, processingAttempts.inputId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .innerJoin(
        processingProfileRecords,
        eq(processingProfileRecords.id, processingAttempts.profileId),
      )
      .innerJoin(
        processingJobs,
        and(
          eq(processingJobs.id, processingAttempts.jobId),
          eq(processingJobs.batchId, processingAttempts.batchId),
        ),
      )
      .where(eq(processingAttempts.id, id)),
  )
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
    `SELECT p.id, j.id AS job_id, p.value_bytes, p.value_digest, o.created_at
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
    `SELECT id, subject_id, queue_generation::text AS generation, retry_match, step_instructions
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

export function countOwnProposals(client: PoolClient, added: string[], jobJobId: string) {
  return client.query<{ own: number }>(
    `SELECT count(*)::int AS own FROM public.processing_proposal p
     WHERE p.id = ANY($1::uuid[]) AND public.processing_proposal_job(p.id)=$2`,
    [added, jobJobId],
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

// Carry-overs on `agent_session`, kept as they were until the agents owner PR.
export function selectSessionStates(client: PoolClient, retainedJobs: { attemptId: string }[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: agentSessions.attemptId, state: agentSessions.sessionState })
      .from(agentSessions)
      .where(
        inArray(
          agentSessions.attemptId,
          retainedJobs.map((job) => job.attemptId),
        ),
      ),
  )
}

export function selectInterruptedSessionStates(
  client: PoolClient,
  interrupted: { job: { attemptId: string } }[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: agentSessions.attemptId, state: agentSessions.sessionState })
      .from(agentSessions)
      .where(
        inArray(
          agentSessions.attemptId,
          interrupted.map(({ job }) => job.attemptId),
        ),
      ),
  )
}

export function selectOwnedAttemptJob(
  client: PoolClient,
  id: string,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select(jobColumns)
      .from(processingJobs)
      .innerJoin(processingAttempts, eq(processingAttempts.jobId, processingJobs.id))
      .innerJoin(processingInputs, eq(processingInputs.id, processingAttempts.inputId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .where(
        and(
          eq(processingAttempts.id, id),
          eq(commands.actorId, actorId),
          eq(commands.targetId, targetId),
          eq(commands.targetContextId, targetContextId),
        ),
      ),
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

export function selectCurrentProposalsByJob(
  client: PoolClient,
  chunk: string[],
  perJobCap: number,
) {
  return client.query<{
    id: string
    attempt_id: string
    message_id: string
    value_bytes: Buffer
    value_digest: Buffer
    job_id: string
    command_id: string
    manifest_digest: Buffer
    envelope_bytes: Buffer
    envelope_digest: Buffer
    disposition: string
  }>(
    `WITH ranked AS (
         SELECT
           p.id, p.attempt_id, p.message_id, p.value_bytes, p.value_digest,
           member.job_id, a.command_id,
           i.manifest_digest,
           m.envelope_bytes, m.envelope_digest, m.disposition,
           ROW_NUMBER() OVER (PARTITION BY member.job_id ORDER BY p.id) AS rn
         FROM public.processing_proposal p
         INNER JOIN public.processing_attempt a ON a.id = p.attempt_id
         INNER JOIN public.processing_attempt_lot member
           ON member.attempt_id = a.id AND member.job_id = public.processing_proposal_job(p.id)
         INNER JOIN public.processing_job j ON j.id = member.job_id AND j.current_attempt_id = a.id
         INNER JOIN public.processing_input i ON i.id = member.input_id
         INNER JOIN public.processing_message m ON m.id = p.message_id
         WHERE member.job_id = ANY($1::uuid[])
       )
       SELECT id, attempt_id, message_id, value_bytes, value_digest,
              job_id, command_id, manifest_digest, envelope_bytes, envelope_digest, disposition
       FROM ranked
       WHERE rn <= $2
       ORDER BY job_id, id`,
    [chunk, perJobCap],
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
              revision, state, spec_bytes, spec_digest, asked_at,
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
               ?| ARRAY(SELECT jsonb_array_elements_text(p.relies_on->'fields'))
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
    `WITH RECURSIVE moved(id) AS (
       SELECT pm.proposal_id FROM public.processing_proposal_match pm
       JOIN public.processing_match m ON m.lot_id=pm.lot_id
       WHERE m.batch_id=$1 AND (m.outcome_revision IS DISTINCT FROM pm.outcome_revision
         OR m.identity_revision IS DISTINCT FROM pm.identity_revision
         OR public.processing_match_binding(pm.lot_id) IS DISTINCT FROM pm.binding)
       UNION
       SELECT p.id FROM public.processing_proposal p
       JOIN public.processing_attempt a ON a.id=p.attempt_id
       JOIN moved ON p.relies_on->'sources' @> jsonb_build_array(
         jsonb_build_object('kind','proposal','proposal_id',moved.id::text))
       WHERE a.batch_id=$1
     )
     SELECT id FROM moved`,
    [batchId],
  )
}

export function selectRetainedQuestion(client: PoolClient, id: string) {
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
      .where(eq(processingQuestions.id, id)),
  )
}

export function selectCommandAttempt(client: PoolClient, commandId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: processingAttempts.id })
      .from(processingAttempts)
      .where(eq(processingAttempts.commandId, commandId)),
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

/** Attempts sealed for one of `profiles`. */
export function attemptProfileIn(profiles: string[]) {
  return inArray(processingAttempts.profileId, profiles)
}

/** Attempts sealed for none of `profiles`. */
export function attemptProfileNotIn(profiles: string[]) {
  return notInArray(processingAttempts.profileId, profiles)
}
