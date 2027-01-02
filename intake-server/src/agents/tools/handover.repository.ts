import type { PoolClient } from 'pg'

/**
 * Moves the messages session `fromAttemptId` was sent through this lot and never given. One it was
 * given but hasn't acknowledged stays: it may have acted on it.
 */
export function insertHandovers(
  client: PoolClient,
  lineageId: string,
  fromAttemptId: string,
  toAttemptId: string | null,
  queueGeneration: string | null,
) {
  return client.query(
    `INSERT INTO public.agent_session_inbox_handover(item_id,from_attempt_id,to_attempt_id,queue_generation)
     SELECT i.id, $2, $3, $4 FROM public.agent_session_inbox i
      WHERE i.session_lineage_id=$1 AND i.expected_attempt_id IS NOT NULL
        AND public.inbox_item_reads(i.id, i.expected_attempt_id, $2)
        AND i.seq > COALESCE((SELECT c.acked_seq FROM public.agent_session_cursor c
                               WHERE c.session_lineage_id=$1), 0)
        AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_release r WHERE r.item_id=i.id)
     ON CONFLICT (item_id, from_attempt_id) DO NOTHING`,
    [lineageId, fromAttemptId, toAttemptId, queueGeneration],
  )
}

export function updateHandoverGeneration(
  client: PoolClient,
  lineageId: string,
  queueGeneration: string,
) {
  return client.query(
    `UPDATE public.agent_session_inbox_handover h SET queue_generation=$2::bigint
       FROM public.agent_session_inbox i
      WHERE i.id=h.item_id AND i.session_lineage_id=$1 AND h.to_attempt_id IS NULL
        AND h.queue_generation=$2::bigint - 1`,
    [lineageId, queueGeneration],
  )
}

export function updateHandoverAttempt(
  client: PoolClient,
  lineageId: string,
  queueGeneration: string,
  attemptId: string,
) {
  return client.query(
    `UPDATE public.agent_session_inbox_handover h SET to_attempt_id=$3
       FROM public.agent_session_inbox i
      WHERE i.id=h.item_id AND i.session_lineage_id=$1 AND h.to_attempt_id IS NULL
        AND h.queue_generation=$2::bigint`,
    [lineageId, queueGeneration, attemptId],
  )
}

export interface NamedItemRow {
  id: string
  lineage_id: string
  expected_attempt_id: string
  acked_by: string | null
  given: boolean
  moves: { from: string; to: string | null; generation: string | null }[]
}

/** What became of each of these items that names a session; items naming none are left out. */
export function selectNamedItems(client: PoolClient, itemIds: readonly string[]) {
  return client.query<NamedItemRow>(
    `SELECT i.id, i.session_lineage_id AS lineage_id, i.expected_attempt_id, k.attempt_id AS acked_by,
            EXISTS (SELECT 1 FROM public.agent_session_inbox_release r WHERE r.item_id=i.id) AS given,
            COALESCE((SELECT json_agg(json_build_object('from', h.from_attempt_id,
                        'to', h.to_attempt_id, 'generation', h.queue_generation::text))
                        FROM public.agent_session_inbox_handover h WHERE h.item_id=i.id), '[]') AS moves
       FROM public.agent_session_inbox i
       LEFT JOIN public.agent_session_ack k ON k.session_lineage_id=i.session_lineage_id
            AND k.from_seq < i.seq AND i.seq <= k.to_seq
      WHERE i.id=ANY($1::uuid[]) AND i.expected_attempt_id IS NOT NULL`,
    [[...itemIds]],
  )
}

/** Which of these inbox items a session was given. */
export function selectGivenItems(client: PoolClient, itemIds: readonly string[]) {
  return client.query<{ item_id: string }>(
    'SELECT item_id FROM public.agent_session_inbox_release WHERE item_id=ANY($1::uuid[])',
    [[...itemIds]],
  )
}
