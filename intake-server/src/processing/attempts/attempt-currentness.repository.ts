import { and, eq, notExists, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import type { ReliedField } from '@invimport/contracts'
import { agentSessions } from '#/agents/schema.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  processingAttempts,
  processingJobs,
  processingProposals,
  processingProposalStale,
} from '#/processing/schema.ts'

/**
 * Processing-only fragment: the fields the proposal aliased `p` relies on, for supersession and
 * the provisional check. A facts record's quantity yields to the operator's count, so it is left
 * out of a facts record's fields.
 */
export const RELIED_FIELDS = `(CASE
  WHEN convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version'='examine-facts/1'
  THEN (p.relies_on->'fields') - 'quantity' ELSE p.relies_on->'fields' END)`

export function selectAttemptStage(client: PoolClient, originAttemptId: string) {
  return client.query<{ stage: 'examine' | 'research' | 'images' }>(
    `SELECT j.stage FROM public.processing_attempt a
     JOIN public.processing_job j ON j.id=a.job_id WHERE a.id=$1`,
    [originAttemptId],
  )
}

export function selectProposalsOnFields(
  client: PoolClient,
  inputBatchId: string,
  inputSubjectId: string | null,
  inputFields: readonly ('quantity' | 'research' | 'images' | 'markings' | 'identity')[],
  {
    factsQuantity = false,
    changed = [],
  }: {
    /** Counts a facts record as relying on the quantity, for an answer that set none. */
    factsQuantity?: boolean
    /** The lot's values that changed: an output naming every one of them doesn't match by quantity. */
    changed?: readonly ReliedField[]
  } = {},
) {
  return client.query<{ id: string; lineage: string }>(
    `WITH direct AS (
       SELECT p.id, j.id AS lineage FROM public.processing_proposal p
       JOIN public.processing_attempt a ON a.id=p.attempt_id
       JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
       WHERE j.batch_id=$1 AND p.relies_on IS NOT NULL
         AND COALESCE(j.subject_id,
               (convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id')::uuid)=$2::uuid
         AND ${factsQuantity ? "(p.relies_on->'fields')" : RELIED_FIELDS} ?| (CASE
               WHEN $4::jsonb <> '[]' AND p.relies_on->'values' @> $4::jsonb
               THEN array_remove($3::text[],'quantity') ELSE $3::text[] END)
         AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
     ), downstream AS (
       SELECT p.id, j.id AS lineage FROM public.processing_proposal p
       JOIN public.processing_attempt a ON a.id=p.attempt_id
       JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
       JOIN direct d ON p.relies_on->'sources' @> jsonb_build_array(jsonb_build_object('kind','proposal','proposal_id',d.id::text))
       WHERE NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
     )
     SELECT id, lineage FROM direct UNION SELECT id, lineage FROM downstream`,
    [
      inputBatchId,
      inputSubjectId,
      [...inputFields],
      JSON.stringify(changed.map((field) => ({ lot_id: inputSubjectId, field }))),
    ],
  )
}

/** Each value of these lots a proposal not yet stale names, with the reference it read. */
export function selectReliedValues(client: PoolClient, batchId: string, lotIds: readonly string[]) {
  return client.query<{
    id: string
    lineage: string
    lot_id: string
    field: ReliedField
    ref: string
  }>(
    `SELECT p.id, j.id AS lineage, v.lot_id, v.field, v.ref
     FROM public.processing_proposal p
     JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
     CROSS JOIN LATERAL jsonb_to_recordset(p.relies_on->'values')
       AS v(lot_id text, field text, ref text)
     WHERE j.batch_id=$1 AND p.relies_on ? 'values' AND v.lot_id=ANY($2::text[])
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
     ORDER BY p.id, v.lot_id, v.field`,
    [batchId, [...lotIds]],
  )
}

export function selectObservationVersion(client: PoolClient, observationId: string) {
  return client.query<{ evidence_id: string; version_id: string }>(
    `SELECT v.evidence_id, o.evidence_version_id AS version_id
     FROM public.capture_evidence_observation o JOIN public.media_version v ON v.id=o.evidence_version_id
     WHERE o.id=$1`,
    [observationId],
  )
}

export function selectProposalsCitingObservation(
  client: PoolClient,
  observationId: string,
  lotId: string,
) {
  return client.query<{ id: string; lineage: string; fields: string[] }>(
    `SELECT p.id, j.id AS lineage, ARRAY(SELECT jsonb_array_elements_text(p.relies_on->'fields')) AS fields
     FROM public.processing_proposal p
     JOIN public.processing_attempt a ON a.id=p.attempt_id JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
     WHERE j.batch_id=(SELECT l.batch_id FROM public.capture_lot l WHERE l.id=$2)
       AND p.relies_on->'sources' @> jsonb_build_array(jsonb_build_object('kind','evidence_observation','evidence_observation_id',$1::text))
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)`,
    [observationId, lotId],
  )
}

export function selectProposalsCitingProposals(
  client: PoolClient,
  ids: string,
  ids2: readonly string[],
) {
  return client.query<{ id: string; lineage: string; fields: string[] }>(
    `SELECT p.id, j.id AS lineage,
       ARRAY(SELECT jsonb_array_elements_text(p.relies_on->'fields')) AS fields
     FROM public.processing_proposal p
     JOIN public.processing_attempt a ON a.id=p.attempt_id JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
     WHERE j.batch_id=(SELECT j2.batch_id FROM public.processing_proposal p2
                       JOIN public.processing_attempt a2 ON a2.id=p2.attempt_id
                       JOIN public.processing_job j2 ON j2.id=a2.job_id WHERE p2.id=$1::uuid)
       AND EXISTS (SELECT 1 FROM unnest($2::uuid[]) AS stale(id)
         WHERE p.relies_on->'sources' @> jsonb_build_array(jsonb_build_object('kind','proposal','proposal_id',stale.id::text)))
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)`,
    [ids, [...ids2]],
  )
}

export function selectProposalLineages(client: PoolClient, staleIds: readonly string[]) {
  return client.query<{ id: string; lineage: string; lead: boolean; facts: boolean }>(
    `SELECT p.id, j.id AS lineage, (j.subject_id IS NULL) AS lead,
       convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version'='examine-facts/1' AS facts
     FROM public.processing_proposal p
     JOIN public.processing_attempt a ON a.id=p.attempt_id JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
     WHERE p.id = ANY($1::uuid[])`,
    [[...staleIds]],
  )
}

export function selectLiveLeadJob(client: PoolClient, batchId: string) {
  return client.query<{ id: string }>(
    `SELECT j.id FROM public.processing_job j
     JOIN public.processing_attempt a ON a.id=j.current_attempt_id
     JOIN public.agent_session s ON s.attempt_id=a.id
     WHERE j.batch_id=$1 AND j.stage='examine' AND j.subject_id IS NULL
       AND a.state NOT IN ('cancelled','superseded') AND s.session_state IS NOT NULL
     ORDER BY j.id LIMIT 1`,
    [batchId],
  )
}

export function selectEvidenceSourceIds(
  client: PoolClient,
  inputBatchId: string,
  inputEvidenceIds: readonly string[],
) {
  return client.query<{ versions: string[]; observations: string[]; notes: string[] }>(
    `SELECT
       ARRAY(SELECT v.id::text FROM public.media_version v
             WHERE v.batch_id=$1 AND v.evidence_id = ANY($2::uuid[])) AS versions,
       ARRAY(SELECT o.id::text FROM public.capture_evidence_observation o
             JOIN public.media_version v ON v.id=o.evidence_version_id
             WHERE v.batch_id=$1 AND v.evidence_id = ANY($2::uuid[])) AS observations,
       ARRAY(SELECT n.id::text FROM public.media_evidence_note n
             WHERE n.batch_id=$1 AND n.evidence_id = ANY($2::uuid[])) AS notes`,
    [inputBatchId, [...inputEvidenceIds]],
  )
}

export function selectProposalsCitingEvidence(
  client: PoolClient,
  inputBatchId: string,
  versions: string[],
  observations: string[],
  notes: string[],
  lotsOf: string[],
) {
  return client.query<{ id: string; lineage: string }>(
    `SELECT p.id, j.id AS lineage FROM public.processing_proposal p
     JOIN public.processing_attempt a ON a.id=p.attempt_id
     JOIN public.processing_input i ON i.id=a.input_id
     JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
     WHERE j.batch_id=$1 AND p.relies_on IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
       AND (EXISTS (
         SELECT 1 FROM (
           SELECT jsonb_array_elements(p.relies_on->'sources') AS source
           UNION ALL
           SELECT jsonb_path_query(convert_from(p.value_bytes,'UTF8')::jsonb, 'lax $.**.sources[*]')
           UNION ALL
           -- research/1 names a retained datasheet PDF outside any sources list.
           SELECT jsonb_path_query(convert_from(p.value_bytes,'UTF8')::jsonb, 'lax $.datasheet.version')
           UNION ALL
           -- examine-identity/2's markings rest on their observations.
           SELECT jsonb_build_object('kind','evidence_observation','evidence_observation_id',m)
           FROM jsonb_path_query(convert_from(p.value_bytes,'UTF8')::jsonb, 'lax $.markings[*].observation_id') AS m
         ) cited
         WHERE (cited.source->>'kind'='media_version'
                AND cited.source->>'version_id' = ANY($2::text[]))
            OR (cited.source->>'kind'='evidence_observation'
                AND cited.source->>'evidence_observation_id' = ANY($3::text[]))
            OR (cited.source->>'kind'='note' AND cited.source->>'note_id' = ANY($4::text[])))
       -- A stable identity kept its lot as it was; removing a member's evidence changes that lot.
       OR EXISTS (
         SELECT 1 FROM public.processing_identity_basis b
         CROSS JOIN LATERAL jsonb_each(b.members) kept
         CROSS JOIN LATERAL jsonb_array_elements(kept.value) member
         WHERE b.proposal_id=p.id AND member->>'id' = ANY($3::text[]))
       -- A /7 proposal citing the observation set of a lot whose member's evidence went.
       OR (convert_from(i.manifest_bytes,'UTF8')::jsonb->>'schema_version'='bench-intake-input/7'
           AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.relies_on->'sources') src
                       WHERE src->>'kind'='observation_set' AND src->>'lot_id' = ANY($5::text[]))))
     ORDER BY p.id`,
    [inputBatchId, versions, observations, notes, lotsOf],
  )
}

export function selectProposalsOnObservations(
  client: PoolClient,
  inputBatchId: string,
  inputObservationId: string,
  inputAlsoAlters: readonly string[],
  /** Leaves out Examine's identity and Research's amendments, for a count or same-item mark. */
  identityStands: boolean,
) {
  return client.query<{ id: string; lineage: string }>(
    `SELECT p.id, j.id AS lineage FROM public.processing_proposal p
     JOIN public.processing_attempt a ON a.id=p.attempt_id
     JOIN public.processing_input i ON i.id=a.input_id
     JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
     WHERE j.batch_id=$1
       AND convert_from(i.manifest_bytes,'UTF8')::jsonb->>'schema_version'='bench-intake-input/7'
       AND EXISTS (SELECT 1 FROM unnest($2::text[]) AS altered(id)
         WHERE p.relies_on->'sources' @> jsonb_build_array(jsonb_build_object(
                 'kind','evidence_observation','evidence_observation_id',altered.id))
            -- Examine's markings of the observation, verbatim, rest on its reading too.
            OR jsonb_path_exists(convert_from(p.value_bytes,'UTF8')::jsonb,
              '$.markings[*] ? (@.observation_id == $id)', jsonb_build_object('id', altered.id))
            -- An identity whose kept lots hold it rests on it too, cited or not.
            OR EXISTS (SELECT 1 FROM public.processing_identity_basis b
                       CROSS JOIN LATERAL jsonb_each(b.members) kept
                       CROSS JOIN LATERAL jsonb_array_elements(kept.value) member
                       WHERE b.proposal_id=p.id AND member->>'id' = altered.id))
       -- Neither Examine's identity nor Research's amendment can rely on the quantity.
       AND NOT ($3::boolean AND (
         EXISTS (SELECT 1 FROM public.processing_identity_basis b WHERE b.proposal_id=p.id)
         OR convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version'='research-identity/1'))
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
     ORDER BY p.id`,
    [inputBatchId, [inputObservationId, ...inputAlsoAlters], identityStands],
  )
}

export function lockLotStageJobSession(
  client: PoolClient,
  batchId: string,
  subjectId: string,
  stage: 'research' | 'images',
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: processingJobs.id,
        attemptId: processingAttempts.id,
        attemptState: processingAttempts.state,
        turnCount: agentSessions.turnCount,
        providerSessionId: agentSessions.nativeSessionId,
      })
      .from(processingJobs)
      .innerJoin(processingAttempts, eq(processingAttempts.id, processingJobs.currentAttemptId))
      .leftJoin(agentSessions, eq(agentSessions.attemptId, processingAttempts.id))
      .where(
        and(
          eq(processingJobs.batchId, batchId),
          eq(processingJobs.subjectId, subjectId),
          eq(processingJobs.stage, stage),
        ),
      )
      .for('update', { of: processingJobs }),
  )
}

export function selectFreshJobProposals(client: PoolClient, jobId: string, client2: PoolClient) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: processingProposals.id })
      .from(processingProposals)
      .where(
        and(
          sql`public.processing_proposal_job(${processingProposals.id}) = ${jobId}::uuid`,
          notExists(
            queryDatabase(client2)
              .select({ id: processingProposalStale.proposalId })
              .from(processingProposalStale)
              .where(eq(processingProposalStale.proposalId, processingProposals.id)),
          ),
        ),
      ),
  )
}

export function selectProposalsBuiltOn(
  client: PoolClient,
  batchId: string,
  ids: readonly string[],
) {
  return client.query<{ id: string }>(
    `WITH RECURSIVE built(id) AS (
       SELECT unnest($2::uuid[])
       UNION
       -- UNION keeps each proposal once, so a cycle ends and the closure is complete.
       SELECT p.id FROM built b
       JOIN public.processing_proposal p
         ON p.relies_on->'sources' @> jsonb_build_array(jsonb_build_object('kind','proposal','proposal_id',b.id::text))
       JOIN public.processing_attempt a ON a.id=p.attempt_id AND a.batch_id=$1
       WHERE NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
     )
     SELECT DISTINCT id FROM built`,
    [batchId, [...ids]],
  )
}

export function selectOtherLotIdentities(
  client: PoolClient,
  batchId: string,
  lotId: string,
  proposalId: string,
) {
  return client.query<{ id: string }>(
    `SELECT p.id FROM public.processing_proposal p
     JOIN public.processing_attempt a ON a.id=p.attempt_id
     JOIN public.processing_job j ON j.id=a.job_id AND j.stage='examine' AND j.batch_id=$1
     WHERE p.id<>$3 AND p.relies_on->'fields' ? 'identity'
       AND convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id'=$2::text
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
     ORDER BY p.id`,
    [batchId, lotId, proposalId],
  )
}

/** The lot's current facts records from the lead, other than `proposalId` when one is given. */
export function selectOtherLotFacts(
  client: PoolClient,
  batchId: string,
  lotId: string,
  proposalId: string | null,
) {
  return client.query<{ id: string }>(
    `SELECT p.id FROM public.processing_proposal p
     JOIN public.processing_attempt a ON a.id=p.attempt_id
     JOIN public.processing_job j ON j.id=a.job_id AND j.stage='examine' AND j.batch_id=$1
     WHERE ($3::uuid IS NULL OR p.id<>$3)
       AND convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version'='examine-facts/1'
       AND convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id'=$2::text
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
     ORDER BY p.id`,
    [batchId, lotId, proposalId],
  )
}

export function selectStableLotIdentity(client: PoolClient, batchId: string, lotId: string) {
  return client.query<{ id: string }>(
    `SELECT p.id FROM public.processing_proposal p
     JOIN public.processing_attempt a ON a.id=p.attempt_id
     JOIN public.processing_job j ON j.id=a.job_id AND j.stage='examine' AND j.batch_id=$1
     JOIN public.processing_message m ON m.id=p.message_id
     JOIN public.capture_lot l ON l.id=$2
     WHERE p.relies_on->'fields' ? 'identity'
       AND convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id'=$2::text
       AND p.relies_on->'sources' @> jsonb_build_array(jsonb_build_object(
         'kind','observation_set','lot_id',$2::text,'version',l.observation_set_version::text))
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
     ORDER BY a.number DESC, m.sequence DESC
     LIMIT 1`,
    [batchId, lotId],
  )
}

export function advisoryLockIdentityBasis(client: PoolClient, broken: string) {
  return client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('identity-basis:' || a.batch_id::text, 0))
     FROM public.processing_proposal p JOIN public.processing_attempt a ON a.id=p.attempt_id
     WHERE p.id=$1`,
    [broken],
  )
}

export function selectProposalOwners(client: PoolClient, fresh: string[]) {
  return client.query<{
    id: string
    lineage: string
    revision: string
    retired: boolean
  }>(
    `SELECT p.id, j.id AS lineage, b.revision::text AS revision,
       EXISTS (SELECT 1 FROM public.processing_identity_basis ib
               JOIN public.capture_lot_retirement r ON r.lot_id=ib.lot_id
               WHERE ib.proposal_id=p.id) AS retired
     FROM public.processing_proposal p
     JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
     JOIN public.capture_batch b ON b.id=j.batch_id
     WHERE p.id = ANY($1::uuid[]) ORDER BY p.id`,
    [fresh],
  )
}
