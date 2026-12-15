import type { PoolClient } from 'pg'

/** Each live session's instruction destinations. Group members keep their own inboxes. */
const liveInstructions = `SELECT s.attempt_id, s.session_state, w.batch_id,
    CASE WHEN w.group_lineage_id IS NULL THEN s.session_lineage_id ELSE w.job_id END AS lineage_id
  FROM public.processing_lot_work w JOIN public.agent_session s ON s.attempt_id=w.attempt_id
  WHERE s.session_lineage_id IS NOT NULL AND s.session_state NOT IN ('cancelling','cancelled','failed')
    AND (w.group_lineage_id IS NULL OR w.membership_state='active')`

export function selectDeliveredInstructionIds(
  client: PoolClient,
  lineage: string,
  instructionIds: string[],
) {
  return client.query<{ id: string }>(
    `SELECT payload->>'instruction_id' AS id FROM public.agent_session_inbox
         WHERE session_lineage_id=$1 AND kind='instruction'
           AND payload->>'instruction_id' = ANY($2::text[])`,
    [lineage, instructionIds],
  )
}

export function selectPendingInstructionIds(client: PoolClient, lineageId: string) {
  return client.query<{ id: string }>(
    `SELECT i.payload->>'instruction_id' AS id FROM public.agent_session_inbox i
     LEFT JOIN public.agent_session_cursor c ON c.session_lineage_id=i.session_lineage_id
     WHERE i.session_lineage_id=$1 AND i.kind='instruction' AND i.seq>coalesce(c.acked_seq,0)
       AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id=i.id)`,
    [lineageId],
  )
}

export function insertRetiredWithdrawals(client: PoolClient, lineageId: string) {
  return client.query(
    `INSERT INTO public.agent_session_inbox_withdrawal(item_id)
     SELECT i.id FROM public.agent_session_inbox i
     LEFT JOIN public.agent_session_cursor c ON c.session_lineage_id=i.session_lineage_id
     WHERE i.session_lineage_id=$1 AND i.kind='instruction' AND i.payload->>'group_id' IS NOT NULL
       AND i.seq > coalesce(c.acked_seq,0)
       AND ${retiredGroupSql("(i.payload->>'group_id')::uuid")}
     ON CONFLICT (item_id) DO NOTHING`,
    [lineageId],
  )
}

export function insertGroupWithdrawals(client: PoolClient, batchId: string, groupId: string) {
  return client.query(
    `INSERT INTO public.agent_session_inbox_withdrawal(item_id)
     SELECT i.id FROM public.agent_session_inbox i
     JOIN public.agent_session_lineage j ON j.id=i.session_lineage_id AND j.batch_id=$1
     LEFT JOIN public.agent_session_cursor c ON c.session_lineage_id=i.session_lineage_id
     WHERE i.kind='instruction' AND i.payload->>'group_id'=$2::text
       AND i.seq > coalesce(c.acked_seq,0)
       AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_release r WHERE r.item_id=i.id)
       AND ${stageLineageSql('i.session_lineage_id')}
     ON CONFLICT (item_id) DO NOTHING`,
    [batchId, groupId],
  )
}

export function selectMissingInstructions(
  client: PoolClient,
  batchIds: string[],
  maxRelaysPerPass: 200,
) {
  return client.query<{
    lineage_id: string
    batch_id: string
    stream_id: string
    id: string
    group_id: string | null
    text: string
  }>(
    `WITH latest AS (
         SELECT DISTINCT ON (i.batch_id, i.group_id) i.id, i.batch_id, i.group_id, i.text, b.stream_id
           FROM capture_instruction i JOIN capture_batch b ON b.id=i.batch_id
          WHERE b.id = ANY($1::uuid[])
          ORDER BY i.batch_id, i.group_id, i.version DESC, i.created_at DESC
       ), live AS (${liveInstructions})
       SELECT live.lineage_id, live.batch_id, latest.stream_id, latest.id, latest.group_id, latest.text
         FROM live JOIN latest ON latest.batch_id=live.batch_id
        WHERE NOT EXISTS (
          SELECT 1 FROM agent_session_inbox x
           WHERE x.session_lineage_id=live.lineage_id
             AND x.idempotency_key LIKE 'instruction:' || latest.id::text || '%')
          -- A stage (input /7) session isn't given a retired group's instruction.
          AND NOT (latest.group_id IS NOT NULL AND ${retiredGroupSql('latest.group_id')}
            AND ${stageLineageSql('live.lineage_id')})
        ORDER BY live.batch_id, live.lineage_id, latest.id
        LIMIT $2`,
    [batchIds, maxRelaysPerPass],
  )
}

/**
 * SQL that holds when a session lineage's current attempt runs a `/7` input, whose sessions
 * aren't given a retired group's instructions. `lineage` is an SQL expression for its id.
 */
function stageLineageSql(lineage: string) {
  // A lot group's lineage, and a lot job waiting unclaimed for one, are `/7` only.
  return `(EXISTS (SELECT 1 FROM public.processing_lot_group sg WHERE sg.lineage_id=${lineage})
    OR EXISTS (SELECT 1 FROM public.processing_job uj WHERE uj.id=${lineage} AND uj.current_attempt_id IS NULL AND uj.queue_generation>0)
    OR EXISTS (SELECT 1 FROM public.processing_job sj
    JOIN public.processing_attempt sa ON sa.id=sj.current_attempt_id
    JOIN public.processing_input si ON si.id=sa.input_id
    WHERE sj.id=${lineage}
      AND convert_from(si.manifest_bytes,'UTF8')::jsonb->>'schema_version'='bench-intake-input/7'))`
}

/** SQL that holds when a group's latest history row retires it. `group` is an SQL expression. */
function retiredGroupSql(group: string) {
  return `EXISTS (SELECT 1 FROM public.media_group_history gh
    WHERE gh.group_id=${group} AND gh.retired
      AND gh.revision=(SELECT max(gx.revision) FROM public.media_group_history gx
        WHERE gx.group_id=${group}))`
}

export function selectIsStageLineage(client: PoolClient, lineageId: string) {
  return client.query(`SELECT ${stageLineageSql('$1::uuid')} AS stage`, [lineageId])
}

export function selectInstructionDestinations(client: PoolClient, batchId: string) {
  return client.query<{
    attempt_id: string
    session_state: string
    lineage_id: string
  }>(`SELECT * FROM (${liveInstructions}) live WHERE batch_id=$1 ORDER BY lineage_id`, [batchId])
}
