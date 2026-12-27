import { commands, outbox } from '#/db/schema.ts'
import { and, eq, exists, inArray, isNull, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { agentSessions } from '#/agents/schema.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { readyUnobservedOriginals } from '#/processing/inputs.repository.ts'
import type { Candidate } from '#/processing/model.ts'
import {
  processingAttemptLots,
  processingAttempts,
  processingInputs,
  processingJobs,
  processingLotWork,
} from '#/processing/schema.ts'

/**
 * Each job's state as the Processing read shows it: its stored state while its input is current,
 * superseded otherwise. The Processing read and a session's brief both read it from here.
 */

/** The job and current-attempt columns every job-state read selects. */
export const jobColumns = {
  id: processingJobs.id,
  batchId: processingJobs.batchId,
  subjectId: processingJobs.subjectId,
  stage: processingJobs.stage,
  revision: processingJobs.revision,
  state: processingJobs.state,
  currentAttemptId: processingJobs.currentAttemptId,
  attemptId: processingAttempts.id,
  attemptState: processingAttempts.state,
  commandId: processingAttempts.commandId,
  attemptNumber: processingAttempts.number,
  inputBytes: processingInputs.manifestBytes,
  inputDigest: processingInputs.manifestDigest,
}

export const processingAttemptColumns = {
  id: processingAttempts.id,
  batch_id: processingAttempts.batchId,
  job_id: processingAttempts.jobId,
  number: sql<string>`${processingAttempts.number}::text`,
  input_id: processingAttempts.inputId,
  command_id: processingAttempts.commandId,
  state: processingAttempts.state,
  last_sequence: sql<string>`${processingAttempts.lastSequence}::text`,
}

/**
 * Whether the lead job `lead` has version `v`: in its current attempt's opening manifest, which is
 * what that attempt pinned, or in a notice, which every attempt of the job can read. An earlier
 * attempt's pins don't count: Start fresh seals the evidence that is the lead's then, so a file
 * unlinked at the time isn't in the new manifest.
 */
function leadHasVersionSql(lead: string) {
  return `(EXISTS (SELECT 1 FROM public.agent_session_inbox i
      WHERE i.session_lineage_id=${lead}.id AND i.kind='evidence' AND i.payload->>'version_id'=v.id::text)
    OR EXISTS (SELECT 1 FROM public.media_command_pin p
      JOIN public.processing_attempt a ON a.command_id=p.command_id
      WHERE a.id=${lead}.current_attempt_id AND p.version_id=v.id))`
}

export function selectExamineCandidates(
  pool: Pool,
  configActorId: string,
  configTargetId: string,
  configTargetContextId: string,
  quietMs: number,
  keys: string[],
  limit: number,
) {
  return pool.query<Candidate>(
    `WITH candidate AS (SELECT b.id AS batch_id, b.stream_id, b.updated_at,
       (SELECT j.id FROM public.processing_job j WHERE j.batch_id=b.id AND j.stage='examine') AS lead_job_id,
       (SELECT count(*)::text || ':' || coalesce(max(r.created_at)::text,'') FROM public.media_version v
         JOIN public.media_decode_command c ON c.version_id=v.id AND c.derivation_id IS NULL
         JOIN public.media_decode_result r ON r.command_id=c.id
         WHERE v.batch_id=b.id)
         -- Note and capture edits change it too, so trimming an oversized note retries the batch.
         || ':' || b.revision::text || ':'
         || coalesce((SELECT mb.revision::text FROM public.media_batch mb WHERE mb.batch_id=b.id),'')
         -- Settings sealed into the lead input too: shortening the style retries an oversized batch.
         || ':' || coalesce((SELECT s.revision::text FROM public.agent_settings s
           WHERE s.actor_id=$1 AND s.target_id=$2 AND s.target_context_id=$3),'')
         AS signature
     FROM public.capture_batch b
     WHERE b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3 AND NOT b.archived
       AND EXISTS (SELECT 1 ${readyUnobservedOriginals} AND v.batch_id=b.id
           AND NOT EXISTS (SELECT 1 FROM public.processing_job lj
             WHERE lj.batch_id=b.id AND lj.stage='examine' AND ${leadHasVersionSql('lj')}))
       AND (SELECT max(r.created_at) FROM public.media_version v
         JOIN public.media_decode_command c ON c.version_id=v.id AND c.derivation_id IS NULL
         JOIN public.media_decode_result r ON r.command_id=c.id
         WHERE v.batch_id=b.id) <= now() - make_interval(secs => $4::double precision / 1000))
     SELECT batch_id, stream_id, lead_job_id, signature FROM candidate
     WHERE NOT (batch_id::text || '|' || signature = ANY($5::text[]))
     ORDER BY updated_at, batch_id
     LIMIT $6`,
    [configActorId, configTargetId, configTargetContextId, quietMs, keys, limit],
  )
}

export function selectUncoveredVersions(
  client: PoolClient | Pool,
  batchId: string,
  leadJobId: string,
) {
  return client.query<{ evidence_id: string; version_id: string }>(
    `SELECT v.evidence_id, v.id AS version_id ${readyUnobservedOriginals} AND v.batch_id=$1
       AND NOT EXISTS (SELECT 1 FROM public.processing_job lj
         WHERE lj.id=$2 AND ${leadHasVersionSql('lj')})
     ORDER BY v.created_at, v.id`,
    [batchId, leadJobId],
  )
}

/**
 * Of a batch's `evidenceIds`, those the lead job knows of: it has the original, or a notice told it
 * the item was deleted. Start fresh can seal such a file with that notice still unread.
 */
export function selectEvidenceLeadKnows(
  client: PoolClient,
  batchId: string,
  leadJobId: string,
  evidenceIds: readonly string[],
) {
  return client.query<{ evidence_id: string }>(
    `SELECT DISTINCT v.evidence_id FROM public.media_version v
     JOIN public.processing_job lj ON lj.id=$2
     WHERE v.batch_id=$1 AND v.kind='original' AND v.evidence_id = ANY($3::uuid[])
       AND (${leadHasVersionSql('lj')} OR EXISTS (SELECT 1 FROM public.agent_session_inbox i
         WHERE i.session_lineage_id=lj.id AND i.kind='revision'
           AND i.payload->'changes' @> jsonb_build_array(jsonb_build_object(
             'kind','evidence','evidence_id',v.evidence_id::text,'removed',true))))`,
    [batchId, leadJobId, [...evidenceIds]],
  )
}

export function selectAttemptedJobs(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select(jobColumns)
      .from(processingJobs)
      // The job's own attempt, or the lot group's it is a member of, with the lot's own input.
      // A lot job waiting unclaimed has no attempt; `unclaimedJobs` lists it.
      .innerJoin(processingLotWork, eq(processingLotWork.jobId, processingJobs.id))
      .innerJoin(processingAttempts, eq(processingAttempts.id, processingLotWork.attemptId))
      .innerJoin(processingInputs, eq(processingInputs.id, processingLotWork.inputId))
      .where(eq(processingJobs.batchId, batchId))
      .orderBy(processingJobs.subjectId, processingJobs.stage),
  )
}

export function lockQueuedSuccessorJobs(
  client: PoolClient,
  subjectId: string,
  successorStages: readonly ['research', 'images'],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: processingJobs.id })
      .from(processingJobs)
      .innerJoin(processingAttempts, eq(processingAttempts.id, processingJobs.currentAttemptId))
      .innerJoin(agentSessions, eq(agentSessions.attemptId, processingAttempts.id))
      .where(
        and(
          eq(processingJobs.subjectId, subjectId),
          inArray(processingJobs.stage, [...successorStages]),
          eq(processingAttempts.state, 'queued'),
          eq(agentSessions.sessionState, 'queued'),
        ),
      )
      .for('update', { of: processingJobs }),
  )
}

export function selectProposalsOnObservationSet(client: PoolClient, lotId: string) {
  return client.query<{ id: string }>(
    `SELECT p.id FROM public.processing_proposal p
     JOIN public.processing_attempt a ON a.id=p.attempt_id
     JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
     WHERE j.batch_id=(SELECT l.batch_id FROM public.capture_lot l WHERE l.id=$1)
       AND p.relies_on->'sources' @> jsonb_build_array(jsonb_build_object('kind','observation_set','lot_id',$1::text))
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)`,
    [lotId],
  )
}

export function lockMemberAttempt(client: PoolClient, jobId: string, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ ...processingAttemptColumns, input_id: processingAttemptLots.inputId })
      .from(processingAttempts)
      .innerJoin(
        processingAttemptLots,
        and(
          eq(processingAttemptLots.attemptId, processingAttempts.id),
          eq(processingAttemptLots.jobId, jobId),
        ),
      )
      .where(eq(processingAttempts.id, id))
      .for('update', { of: processingAttempts }),
  )
}

export function updateAttemptState(
  client: PoolClient,
  state:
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
    | 'interrupted',
  id: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingAttempts)
      .set({ state })
      .where(eq(processingAttempts.id, id)),
  )
}

export function updateLiveAttemptsState(
  client: PoolClient,
  state: (typeof processingAttempts.$inferInsert)['state'],
  ids: string[],
  liveAttemptStates: readonly [
    'queued',
    'running',
    'waiting_for_user',
    'waiting_for_login',
    'waiting_for_capacity',
    'interrupted',
  ],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingAttempts)
      .set({ state: state })
      .where(
        and(
          inArray(processingAttempts.id, ids),
          inArray(processingAttempts.state, [...liveAttemptStates]),
        ),
      ),
  )
}

export function selectJobLiveAttempts(
  client: PoolClient,
  jobId: string,
  liveAttemptStates: readonly [
    'queued',
    'running',
    'waiting_for_user',
    'waiting_for_login',
    'waiting_for_capacity',
    'interrupted',
  ],
) {
  return client.query<{ attempt_id: string; live: boolean }>(
    `SELECT DISTINCT a.id AS attempt_id, a.state = ANY($2::text[]) AS live
     FROM public.processing_attempt a
     LEFT JOIN public.processing_attempt_lot m ON m.attempt_id=a.id AND m.job_id=$1
     WHERE (a.job_id=$1 AND a.state = ANY($2::text[]))
        OR (m.state='active' AND (a.state = ANY($2::text[])
          OR EXISTS (SELECT 1 FROM public.processing_lot_group g WHERE g.attempt_id=a.id)))
     ORDER BY 1`,
    [jobId, [...liveAttemptStates]],
  )
}

/** The commands of queued current attempts that are still to be dispatched, oldest first. */
export function selectDispatchableCommands(
  client: PoolClient,
  actorId: string,
  targetId: string,
  targetContextId: string,
  handlerVersion: string,
  limit: number,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ commandId: processingAttempts.commandId })
      .from(processingAttempts)
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .innerJoin(outbox, eq(outbox.commandId, commands.id))
      .where(
        and(
          eq(commands.actorId, actorId),
          eq(commands.targetId, targetId),
          eq(commands.targetContextId, targetContextId),
          eq(commands.handlerVersion, handlerVersion),
          eq(processingAttempts.state, 'queued'),
          isNull(outbox.ackedAt),
          isNull(outbox.conflictCode),
          // Every lot of a group points at its one attempt, whose command counts once in the limit.
          exists(
            queryDatabase(client)
              .select({ id: processingJobs.id })
              .from(processingJobs)
              .where(eq(processingJobs.currentAttemptId, processingAttempts.id)),
          ),
        ),
      )
      .orderBy(commands.createdAt, commands.id)
      .limit(limit),
  )
}
