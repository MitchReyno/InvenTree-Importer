import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { leadEvidenceSql } from '#/media/lead-evidence.repository.ts'
import { versionRemovedSql } from '#/media/removal/removals.repository.ts'
import type { CurrentJob, Stage } from './model.ts'
import { processingInputs } from './schema.ts'

/**
 * Ready originals that are Examine's and that it has not observed. Callers constrain the batch and
 * lead delivery.
 */
export const readyUnobservedOriginals = `FROM public.media_version v
  JOIN public.media_decode_command c ON c.version_id=v.id AND c.derivation_id IS NULL
  JOIN public.media_decode_result r ON r.command_id=c.id AND r.state='ready'
  WHERE v.kind='original' AND NOT ${versionRemovedSql('v')} AND ${leadEvidenceSql('v')}
    AND NOT EXISTS (SELECT 1 FROM public.capture_evidence_observation o WHERE o.evidence_version_id=v.id)`

/**
 * A digest of what an identity takes from an observation: all it reads and its region. Its count
 * and same-item mark are the facts', its page and version never change, and its status and lot
 * are checked beside it. `leavesIdentity` is the same rule for the stale write.
 */
export const observationContentSql = (row: string) =>
  `encode(sha256(convert_to(
    jsonb_build_object('readings',${row}.readings,'region',${row}.region)::text,'UTF8')),'hex')`

/** An observation as a basis keeps it. */
const keptObservationSql = (row: string) =>
  `jsonb_build_object('id',${row}.id,'content',${observationContentSql(row)})`

/**
 * The lot's members as Capture shows them now, in the shape a basis keeps: each active one not
 * on removed evidence, ordered by id.
 */
export const membersOf = (lot: string) => `COALESCE((
  SELECT jsonb_agg(${keptObservationSql('o')} ORDER BY o.id)
  FROM public.capture_lot_evidence_observation m
  JOIN public.capture_evidence_observation o ON o.id=m.evidence_observation_id
  JOIN public.media_version v ON v.id=o.evidence_version_id
  WHERE m.lot_id=${lot} AND m.status='active' AND o.status='active'
    AND NOT ${versionRemovedSql('v')}), '[]'::jsonb)`

/** The observations a proposal cites in what it relies on, in the shape a basis keeps. */
const citedBy = (proposal: string) => `COALESCE((
  SELECT jsonb_agg(${keptObservationSql('o')} ORDER BY o.id)
  FROM public.processing_proposal p
  CROSS JOIN LATERAL jsonb_array_elements(p.relies_on->'sources') src
  JOIN public.capture_evidence_observation o
    ON src->>'kind'='evidence_observation' AND o.id=(src->>'evidence_observation_id')::uuid
  WHERE p.id=${proposal}), '[]'::jsonb)`

/**
 * Whether the note `id` names was replaced: a photo note by a later note of the same photo, a
 * group or batch note by a later version of it, a group note by its group's ungrouping.
 */
export const replacedNoteSql = (id: string) => `(
  EXISTS (SELECT 1 FROM public.media_evidence_note n
          JOIN public.media_evidence_note later ON later.batch_id=n.batch_id
            AND later.evidence_id=n.evidence_id AND later.revision>n.revision
          WHERE n.id=${id})
  OR EXISTS (SELECT 1 FROM public.capture_instruction n
             JOIN public.capture_instruction later ON later.batch_id=n.batch_id
               AND later.group_id IS NOT DISTINCT FROM n.group_id AND later.version>n.version
             WHERE n.id=${id})
  -- A group note goes with its group when the group is ungrouped.
  OR EXISTS (SELECT 1 FROM public.capture_instruction n
             WHERE n.id=${id} AND n.group_id IS NOT NULL
               AND (SELECT h.retired FROM public.media_group_history h
                    WHERE h.batch_id=n.batch_id AND h.group_id=n.group_id
                    ORDER BY h.revision DESC LIMIT 1)))`

export function selectInputManifests(client: PoolClient, map: string[]) {
  return client.query<{
    id: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
  }>(
    `SELECT id, manifest_bytes, manifest_digest FROM public.processing_input WHERE id = ANY($1::uuid[])`,
    [map],
  )
}

export function insertInput(client: PoolClient, row: typeof processingInputs.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingInputs).values(row))
}

export function selectObservationsOnRemovedMedia(client: PoolClient, batchId: string) {
  return client.query<{ id: string }>(
    `SELECT o.id FROM public.capture_evidence_observation o
       JOIN public.media_version v ON v.id=o.evidence_version_id AND v.batch_id=o.batch_id
      WHERE o.batch_id=$1 AND ${versionRemovedSql('v')}`,
    [batchId],
  )
}

/**
 * Of these proposals, the stale ones resting on a set of observations that holds one of these: a
 * set they cite, as its lot has it now, or for an identity the lots it was published on, as it kept
 * them.
 * A lot keeps an observation whose photo is removed, and the removal makes what rested on it stale,
 * so one still current was published from what was left. Only what an identity kept (`kept`) is sure
 * to be what it was published from.
 * TODO(#1525): misses an observation that left the lot before its photo was removed.
 */
export function selectProposalsOnSetsHolding(
  client: PoolClient,
  proposalIds: readonly string[],
  observationIds: readonly string[],
) {
  return client.query<{ id: string; kept: boolean }>(
    `SELECT p.id,
       EXISTS (SELECT 1 FROM public.processing_identity_basis b WHERE b.proposal_id=p.id) AS kept
     FROM public.processing_proposal p WHERE p.id=ANY($1::uuid[])
       AND EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
       AND ((NOT EXISTS (SELECT 1 FROM public.processing_identity_basis b WHERE b.proposal_id=p.id)
             AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.relies_on->'sources') source
               JOIN public.capture_lot_evidence_observation m ON m.lot_id::text=source->>'lot_id'
               WHERE source->>'kind'='observation_set' AND m.status='active'
                 AND m.evidence_observation_id=ANY($2::uuid[])))
       OR EXISTS (SELECT 1 FROM public.processing_identity_basis b
                  CROSS JOIN LATERAL jsonb_each(b.members) kept
                  CROSS JOIN LATERAL jsonb_array_elements(kept.value) member
                  WHERE b.proposal_id=p.id AND member->>'id'=ANY($2::text[])))`,
    [[...proposalIds], [...observationIds]],
  )
}

/**
 * Of these proposals, those citing a lot's set of observations at a version the lot has moved on
 * from, but for an identity, whose basis keeps what its sets held.
 */
export function selectProposalsOnPastSets(client: PoolClient, proposalIds: readonly string[]) {
  return client.query<{ id: string }>(
    `SELECT p.id FROM public.processing_proposal p
     WHERE p.id=ANY($1::uuid[])
       AND NOT EXISTS (SELECT 1 FROM public.processing_identity_basis b WHERE b.proposal_id=p.id)
       AND EXISTS (SELECT 1 FROM jsonb_path_query(
                     convert_from(p.value_bytes,'UTF8')::jsonb, 'lax $.**.sources[*]') source
                   LEFT JOIN public.capture_lot l ON l.id::text=source->>'lot_id'
                   WHERE source->>'kind'='observation_set'
                     AND l.observation_set_version::text IS DISTINCT FROM source->>'version')`,
    [[...proposalIds]],
  )
}

export function selectLineagesPinningProposals(
  client: PoolClient,
  batchId: string,
  ids: readonly string[],
) {
  return client.query<{ lineage: string; pinned: string[] }>(
    `SELECT j.id AS lineage, ARRAY(
       SELECT jsonb_array_elements_text(convert_from(i.manifest_bytes,'UTF8')::jsonb->'pinned_proposal_ids')
     ) AS pinned
     FROM public.processing_job j
     JOIN public.processing_lot_work w ON w.job_id=j.id
     JOIN public.processing_input i ON i.id=w.input_id
     WHERE j.batch_id=$1 AND w.attempt_state NOT IN ('cancelled','superseded')
       AND (w.group_lineage_id IS NULL OR w.membership_state='active')
       AND (convert_from(i.manifest_bytes,'UTF8')::jsonb->'pinned_proposal_ids') ?| $2::text[]`,
    [batchId, [...ids]],
  )
}

/** The proposals an attempt's input for this lot is pinned to, in a group or on its own. */
export function selectLotInputPins(client: PoolClient, attemptId: string, lotId: string) {
  return client.query<{ id: string }>(
    `SELECT jsonb_array_elements_text(
       convert_from(i.manifest_bytes,'UTF8')::jsonb->'pinned_proposal_ids') AS id
     FROM public.processing_attempt a
     LEFT JOIN (public.processing_attempt_lot m
       JOIN public.processing_job j ON j.id=m.job_id AND j.subject_id=$2)
       ON m.attempt_id=a.id
     JOIN public.processing_input i ON i.id=COALESCE(m.input_id, a.input_id)
     WHERE a.id=$1`,
    [attemptId, lotId],
  )
}

export function insertIdentityBasis(
  client: PoolClient,
  lotId: string,
  proposalId: string,
  batchId: string,
  citedLots: readonly string[],
) {
  return client.query(
    `INSERT INTO public.processing_identity_basis(proposal_id,batch_id,lot_id,members,cited)
     SELECT $2,$3,$1,jsonb_object_agg(lots.id::text, ${membersOf('lots.id')}),
       ${citedBy('$2')}
     FROM (SELECT DISTINCT unnest(array_append($4::uuid[], $1::uuid)) AS id) lots`,
    [lotId, proposalId, batchId, [...citedLots]],
  )
}

export function lockJobWithInput(
  client: PoolClient,
  memberJobId: string,
  attemptId: string,
  memberInputId: string,
) {
  return client.query<{
    batch_id: string
    subject_id: string
    stage: Stage
    manifest_bytes: Buffer
    manifest_digest: Buffer
  }>(
    `SELECT j.batch_id,j.subject_id,j.stage,i.manifest_bytes,i.manifest_digest
       FROM public.processing_job j JOIN public.processing_input i ON i.id=$3
       WHERE j.id=$1 AND j.current_attempt_id=$2 FOR UPDATE OF j`,
    [memberJobId, attemptId, memberInputId],
  )
}

export function selectInputManifest(client: PoolClient, priorInputId: string) {
  return client.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
    'SELECT manifest_bytes,manifest_digest FROM processing_input WHERE id=$1',
    [priorInputId],
  )
}

export function selectCurrentJobs(client: PoolClient, jobIds: readonly string[]) {
  return client.query<CurrentJob>(
    `SELECT j.id, j.batch_id, j.subject_id, j.stage, j.retry_match, s.session_state, j.state AS job_state, j.current_attempt_id AS attempt_id,
            (w.group_lineage_id IS NOT NULL) AS grouped, w.membership_state,
            i.manifest_bytes, i.manifest_digest
       FROM public.processing_job j
       JOIN public.processing_lot_work w ON w.job_id=j.id
       LEFT JOIN public.processing_input i ON i.id=w.input_id
       LEFT JOIN public.agent_session s ON s.attempt_id=w.attempt_id
      WHERE j.id=ANY($1::uuid[])`,
    [jobIds],
  )
}

// Arguments are SQL expressions supplied by this module. Query data remains parameterized.
// `scope` picks the proposals asked about, `p` of attempt `a`.
function failingSql(scope: string, includeStale: string) {
  return `WITH RECURSIVE scoped(id) AS (
       SELECT p.id FROM public.processing_proposal p
       JOIN public.processing_attempt a ON a.id=p.attempt_id
       WHERE ${scope}
     ), rests(root, id) AS (
       SELECT id, id FROM scoped
       UNION
       -- UNION keeps each pair once, so a cycle ends.
       SELECT r.root, (src->>'proposal_id')::uuid FROM rests r
       JOIN public.processing_proposal p ON p.id=r.id
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(p.relies_on->'sources','[]'::jsonb)) src
       WHERE src->>'kind'='proposal'
     )
     SELECT r.root, r.id FROM rests r
     LEFT JOIN public.processing_identity_basis b ON b.proposal_id=r.id
     LEFT JOIN public.processing_proposal p ON p.id=r.id
     -- A stale row counts on the named proposal itself: further down, the stale write's own
     -- cascade decides. A broken basis counts at any depth.
     WHERE (${includeStale} AND r.id=r.root
            AND EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=r.id))
        -- Any output resting on a note, relied on or cited anywhere in its value, that a
        -- later one replaced.
        OR EXISTS (
              SELECT 1 FROM (
                SELECT jsonb_array_elements(p.relies_on->'sources') AS src
                UNION ALL
                SELECT jsonb_path_query(convert_from(p.value_bytes,'UTF8')::jsonb, 'lax $.**.sources[*]')
              ) cited
              WHERE cited.src->>'kind'='note'
                AND ${replacedNoteSql("(cited.src->>'note_id')::uuid")})
        OR (b.proposal_id IS NOT NULL AND (
          -- A retired lot, its own or one it rests on, has no identity to start from.
          EXISTS (SELECT 1 FROM jsonb_object_keys(b.members) kept(lot)
                  JOIN public.capture_lot_retirement rt ON rt.lot_id=kept.lot::uuid)
          OR EXISTS (SELECT 1 FROM jsonb_each(b.members) kept(lot, members)
                  WHERE kept.members IS DISTINCT FROM ${membersOf('kept.lot::uuid')})
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(b.cited) kept(observation)
            LEFT JOIN public.capture_evidence_observation o
              ON o.id=(kept.observation->>'id')::uuid
            WHERE o.status IS DISTINCT FROM 'active'
              OR kept.observation<>${keptObservationSql('o')})
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(p.relies_on->'sources') src
            LEFT JOIN public.capture_lot l
              ON src->>'kind'='observation_set' AND l.id=(src->>'lot_id')::uuid
            WHERE src->>'kind'='observation_set'
              AND (l.id IS NULL OR l.observation_set_version::text<>src->>'version'))))`
}

/** Queue eligibility of the outer group member, for slot priority or for a worker claim. */
export function groupMemberPinFailuresSql() {
  const pins = `ARRAY(SELECT jsonb_array_elements_text(
    convert_from(i.manifest_bytes,'UTF8')::jsonb->'pinned_proposal_ids')::uuid
    FROM public.processing_input i WHERE i.id=gm.input_id)`
  return failingSql(`p.id = ANY(${pins})`, 'true')
}

/** Whether any of these proposals, a SQL array of ids, is no longer current; see `failingSql`. */
export function anyFailingSql(ids: string) {
  return `EXISTS (${failingSql(`p.id = ANY(${ids})`, 'true')})`
}

/** Each proposal in scope with each proposal it rests on that fails; see `failingSql`. */
export function selectFailingProposals(
  client: PoolClient,
  batchId: string | null,
  proposalIds: string[] | null,
  withStale: boolean,
) {
  return client.query<{ root: string; id: string }>(
    failingSql(
      '($1::uuid IS NULL OR a.batch_id=$1) AND ($2::uuid[] IS NULL OR p.id = ANY($2))',
      '$3::boolean',
    ),
    [batchId, proposalIds, withStale],
  )
}

/** Whether the batch has a ready original no observation covers yet. */
export function selectAwaitingFirstExamine(client: PoolClient, batchId: string) {
  return client.query<{ waiting: boolean }>(
    `SELECT EXISTS (SELECT 1 ${readyUnobservedOriginals} AND v.batch_id=$1) AS waiting`,
    [batchId],
  )
}
