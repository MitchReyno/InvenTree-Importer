import type {
  AgentSessionDto,
  ProcessingStageV2Dto,
  ProcessingStateDto,
  SessionStateDto,
} from '@invimport/contracts'
import type { PoolClient } from 'pg'

/**
 * One row per job in the caller's account, its newest session attempt first, with each chip's
 * rule as a column. Parameters: $1–$3 the account, $4 the batch or null, $5–$6 the day bounds or
 * null, $7 the filter, $8 the ended states, $9 the held lot jobs. Done today ends by the attempt's latest transition, never `finished_at`.
 */
export const CLASSIFIED_SESSIONS = `
  WITH accounted AS (
    SELECT a.id AS attempt_id, a.job_id, a.batch_id, a.number, a.state, a.profile_id, a.input_id,
           s.queued_at, s.session_state
      FROM public.processing_attempt a
      JOIN public.agent_session s ON s.attempt_id=a.id
      JOIN public.command c ON c.id=a.command_id
     WHERE c.actor_id=$1 AND c.target_id=$2 AND c.target_context_id=$3
       AND ($4::uuid IS NULL OR a.batch_id=$4::uuid)
  ),
  -- The earlier native runner's record has no session state, and the session history never reads
  -- it. Beside a job's session it shows only while it holds a slot or the lane, folded.
  scoped AS (
    SELECT * FROM accounted x
     WHERE x.session_state IS NOT NULL
        OR EXISTS (SELECT 1 FROM public.agent_slot slot WHERE slot.attempt_id=x.attempt_id)
        OR EXISTS (SELECT 1 FROM public.processing_lane lane WHERE lane.attempt_id=x.attempt_id)
        OR NOT EXISTS (
          SELECT 1 FROM public.processing_attempt_lot m
            JOIN accounted y ON y.attempt_id=m.attempt_id
           WHERE m.job_id=x.job_id AND y.session_state IS NOT NULL)
  ),
  -- Each lot job's newest session, as its session page opens it: its current attempt, or while it
  -- waits for a claim, the newest session it took part in.
  served AS (
    SELECT DISTINCT ON (m.job_id) m.job_id, scoped.attempt_id
      FROM scoped
      JOIN public.processing_attempt_lot m ON m.attempt_id=scoped.attempt_id
      JOIN public.processing_job j ON j.id=m.job_id
     ORDER BY m.job_id, (scoped.session_state IS NOT NULL) DESC,
              COALESCE(j.current_attempt_id=scoped.attempt_id, false) DESC,
              m.joined_at DESC, scoped.number DESC, scoped.attempt_id DESC
  ),
  -- One row per newest session, keyed by a lot still working in it (in it, and not held by Match),
  -- then one still in it, so its drawer and page send to a lot the session reads; then by its anchor
  -- job while that is the anchor's newest, else by the first lot whose newest it is. Each job keys
  -- at most one row and opens that session.
  listed AS (
    SELECT DISTINCT ON (served.attempt_id) served.attempt_id, served.job_id
      FROM served
      JOIN scoped ON scoped.attempt_id=served.attempt_id
      JOIN public.processing_attempt_lot m
        ON m.attempt_id=served.attempt_id AND m.job_id=served.job_id
     ORDER BY served.attempt_id, (m.state='active' AND NOT m.job_id=ANY($9::uuid[])) DESC,
              m.state='active' DESC, served.job_id=scoped.job_id DESC,
              m.joined_at, served.job_id
  ),
  newest AS (
    SELECT scoped.attempt_id, listed.job_id, scoped.batch_id,
           scoped.number, scoped.state, scoped.profile_id, scoped.input_id, scoped.queued_at,
           b.archived, latest.state AS last_state, latest.created_at AS last_at
      FROM listed
      JOIN scoped ON scoped.attempt_id=listed.attempt_id
      JOIN public.capture_batch b ON b.id=scoped.batch_id
      LEFT JOIN LATERAL (
        SELECT t.state, t.created_at FROM public.processing_transition t
         WHERE t.attempt_id=scoped.attempt_id ORDER BY t.sequence DESC LIMIT 1
      ) latest ON true
  ),
  classified AS (
    SELECT newest.*,
           state IN ('failed','interrupted','waiting_for_login','waiting_for_user') AS needs_attention,
           state='running' AS working,
           state='waiting_for_user' AS waiting,
           state IN ('queued','waiting_for_capacity') AS queued,
           COALESCE(state = ANY($8::text[]) AND last_state=state
             AND last_at >= $5::timestamptz AND last_at < $6::timestamptz, false) AS done_today
      FROM newest
  ),
  matched AS (
    SELECT classified.*,
           ($7::text='all' OR NOT archived) AND CASE $7::text
             WHEN 'needs_attention' THEN needs_attention
             WHEN 'working' THEN working
             WHEN 'waiting' THEN waiting
             WHEN 'queued' THEN queued
             WHEN 'done_today' THEN done_today
             ELSE true
           END AS matches
      FROM classified
  )`

export interface PageRow {
  attempt_id: string
  /** The job the row opens, whose session page shows this session. */
  job_id: string
  batch_id: string
  number: string
  state: ProcessingStateDto
  profile_id: string
  queued_at: Date
  archived: boolean
  last_state: ProcessingStateDto | null
  last_at: Date | null
  subject_id: string | null
  stage: ProcessingStageV2Dto
  current_attempt_id: string
  started_at: Date | null
  finished_at: Date | null
  native_session_id: string | null
  actual_model: string | null
  progress: AgentSessionDto['progress']
  session_state: SessionStateDto | null
  occupies_lane: boolean
  manifest_bytes: Buffer
  manifest_digest: Buffer
}

export function selectSessionPage(
  client: PoolClient,
  scopeParameters: unknown[],
  cursorQueuedAt: string | null,
  cursorAttemptId: string | null,
  limit: number,
) {
  return client.query<PageRow>(
    `${CLASSIFIED_SESSIONS}
     SELECT m.attempt_id, m.job_id, m.batch_id, m.number::text, m.state, m.profile_id, m.queued_at,
            m.archived, m.last_state, m.last_at, j.subject_id, j.stage, j.current_attempt_id,
            s.started_at, s.finished_at, s.native_session_id, s.actual_model, s.progress,
            s.session_state, i.manifest_bytes, i.manifest_digest,
            (EXISTS (SELECT 1 FROM public.agent_slot slot WHERE slot.attempt_id=m.attempt_id)
              OR EXISTS (SELECT 1 FROM public.processing_lane lane
                          WHERE lane.attempt_id=m.attempt_id)) AS occupies_lane
       FROM matched m
       JOIN public.processing_job j ON j.id=m.job_id
       JOIN public.agent_session s ON s.attempt_id=m.attempt_id
       JOIN public.processing_input i ON i.id=m.input_id
      WHERE m.matches
        AND ($10::timestamptz IS NULL OR (m.queued_at, m.attempt_id) < ($10::timestamptz, $11::uuid))
      ORDER BY m.queued_at DESC, m.attempt_id DESC
      LIMIT $12`,
    [...scopeParameters, cursorQueuedAt, cursorAttemptId, limit],
  )
}

export function selectSessionCounts(client: PoolClient, scopeParameters: unknown[]) {
  return client.query<Record<string, string>>(
    `${CLASSIFIED_SESSIONS}
     SELECT count(*) FILTER (WHERE needs_attention AND NOT archived)::text AS needs_attention,
            count(*) FILTER (WHERE working AND NOT archived)::text AS working,
            count(*) FILTER (WHERE waiting AND NOT archived)::text AS waiting,
            count(*) FILTER (WHERE queued AND NOT archived)::text AS queued,
            count(*) FILTER (WHERE done_today AND NOT archived)::text AS done_today,
            count(*)::text AS all,
            count(*) FILTER (WHERE queued)::text AS queued_total,
            count(*) FILTER (WHERE waiting)::text AS waiting_total,
            (SELECT count(*) FROM accounted
              WHERE EXISTS (SELECT 1 FROM public.agent_slot slot
                             WHERE slot.attempt_id=accounted.attempt_id)
                 OR EXISTS (SELECT 1 FROM public.processing_lane lane
                             WHERE lane.attempt_id=accounted.attempt_id))::text AS slots_in_use
       FROM matched`,
    scopeParameters,
  )
}

export function selectEarlierAttempts(
  client: PoolClient,
  scopeParameters: unknown[],
  rowAttemptIds: string[],
  maxEarlier: number,
) {
  return client.query<{
    attempt_id: string
    row_attempt_id: string
    job_id: string
    occupies_slot: boolean
    number: string
    state: ProcessingStateDto
    session_state: SessionStateDto | null
    queued_at: Date
    last_state: ProcessingStateDto | null
    last_at: Date | null
    total: string
  }>(
    `${CLASSIFIED_SESSIONS},
     folded AS (
       SELECT scoped.attempt_id, served.attempt_id AS row_attempt_id, scoped.job_id, scoped.number,
              scoped.state, scoped.queued_at,
              EXISTS (SELECT 1 FROM public.agent_slot slot WHERE slot.attempt_id=scoped.attempt_id)
                OR EXISTS (SELECT 1 FROM public.processing_lane lane
                            WHERE lane.attempt_id=scoped.attempt_id) AS occupies_slot
         FROM scoped
         JOIN served ON served.job_id=scoped.job_id
        WHERE served.attempt_id=ANY($10::uuid[])
          AND NOT EXISTS (SELECT 1 FROM listed WHERE listed.attempt_id=scoped.attempt_id)
     )
     SELECT e.* FROM (
       SELECT f.attempt_id, f.row_attempt_id, f.job_id, f.occupies_slot, f.number::text, f.state,
              s.session_state, f.queued_at,
              latest.state AS last_state, latest.created_at AS last_at,
              row_number() OVER (PARTITION BY f.row_attempt_id
                                 ORDER BY f.queued_at DESC, f.number DESC, f.attempt_id DESC)
                AS position,
              (count(*) OVER (PARTITION BY f.row_attempt_id))::text AS total
         FROM folded f
         JOIN public.agent_session s ON s.attempt_id=f.attempt_id
         LEFT JOIN LATERAL (
           SELECT t.state, t.created_at FROM public.processing_transition t
            WHERE t.attempt_id=f.attempt_id ORDER BY t.sequence DESC LIMIT 1
         ) latest ON true
     ) e
     WHERE e.position <= $11 OR e.occupies_slot
     ORDER BY e.row_attempt_id, e.position`,
    [...scopeParameters, rowAttemptIds, maxEarlier],
  )
}
