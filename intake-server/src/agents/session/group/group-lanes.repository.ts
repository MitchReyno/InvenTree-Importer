import { and, asc, eq, gt, not, sql } from 'drizzle-orm'
import {
  deliverableInboxItem,
  pendingCounts,
  wakingInboxItem,
} from '#/agents/tools/inbox.repository.ts'
import type { PoolClient } from 'pg'
import { agentSessionInbox } from '#/agents/schema.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

/** One delivery lane of a lot group: its controls, the group's own items or one lot's. */
export interface LaneFilter {
  /** The group's attempt, which reads the lane. */
  reader: string
  groupId: string
  lineageId: string
  controls: boolean
  /** The lineage's acknowledged cursor; the controls lane reads its own cursor in the query. */
  ackedSeq: bigint | null
  lastGiven?: bigint
  /** The group's own lane, which leaves control items to the controls lane. */
  groupLane: boolean
}

function laneConditions(lane: LaneFilter) {
  const inbox = agentSessionInbox
  const controlItem = sql`(${inbox.kind}='revision' AND
    (coalesce(${inbox.payload}->'changes','[]'::jsonb) @> '[{"kind":"match_hold"}]'::jsonb
     OR coalesce(${inbox.payload}->'changes','[]'::jsonb) @> '[{"kind":"identity_hold"}]'::jsonb
     OR coalesce(${inbox.payload}->'changes','[]'::jsonb) @> '[{"kind":"lot_left"}]'::jsonb))`
  const after = lane.controls
    ? sql`coalesce((SELECT acked_seq FROM public.processing_group_control_cursor WHERE lineage_id=${lane.groupId}),0)`
    : sql`${(lane.ackedSeq ?? 0n).toString()}::bigint`
  return and(
    eq(inbox.sessionLineageId, lane.lineageId),
    gt(inbox.seq, after),
    lane.lastGiven !== undefined ? gt(inbox.seq, lane.lastGiven) : undefined,
    lane.controls ? controlItem : lane.groupLane ? not(controlItem) : undefined,
    deliverableInboxItem(lane.reader),
  )
}

/** The lane's items, and those that may wake an idle session reading all these lineages now. */
export function selectLanePendingCount(
  client: PoolClient,
  lane: LaneFilter,
  lineages: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select(pendingCounts(lineages))
      .from(agentSessionInbox)
      .where(laneConditions(lane)),
  )
}

export function selectLaneItems(client: PoolClient, lane: LaneFilter, limit: number) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(agentSessionInbox)
      .where(laneConditions(lane))
      .orderBy(asc(agentSessionInbox.seq))
      .limit(limit),
  )
}

/**
 * Whether an item for session `reader` was withdrawn and no other may wake it: another session's
 * message says nothing about its wake, and a value notice still settling wakes it later.
 */
export function selectWithdrawnOnly(client: PoolClient, lineageId: string, reader: string) {
  return executeDatabaseQuery(
    queryDatabase(client).execute<{ withdrawn: boolean | null }>(
      sql`SELECT bool_or(w.item_id IS NOT NULL)
            AND bool_and(w.item_id IS NOT NULL OR NOT ${wakingInboxItem(sql.raw('i'))}) AS withdrawn
       FROM public.agent_session_inbox i
       LEFT JOIN public.agent_session_inbox_withdrawal w ON w.item_id=i.id
      WHERE i.session_lineage_id=${lineageId}::uuid
        AND i.seq > coalesce((SELECT c.acked_seq FROM public.agent_session_cursor c
                               WHERE c.session_lineage_id=${lineageId}::uuid),0)
        AND public.inbox_item_reads(i.id, i.expected_attempt_id, ${reader}::uuid)`,
    ),
  )
}

export function selectGroupLaneCursor(client: PoolClient, groupId: string) {
  return client.query<{ acked_seq: string }>(
    'SELECT acked_seq::text FROM public.processing_group_control_cursor WHERE lineage_id=$1',
    [groupId],
  )
}

export function upsertGroupLaneCursor(client: PoolClient, groupId: string, ackedSeq: string) {
  return client.query(
    `INSERT INTO public.processing_group_control_cursor(lineage_id,acked_seq) VALUES($1,$2)
       ON CONFLICT(lineage_id) DO UPDATE SET acked_seq=excluded.acked_seq
       WHERE processing_group_control_cursor.acked_seq < excluded.acked_seq`,
    [groupId, ackedSeq],
  )
}
