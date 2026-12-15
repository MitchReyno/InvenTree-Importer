import { and, asc, count, eq, gt, not, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { agentSessionInbox } from '#/agents/schema.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

/** One delivery lane of a lot group: its controls, the group's own items or one lot's. */
export interface LaneFilter {
  groupId: string
  lineageId: string
  controls: boolean
  /** The lineage's acknowledged cursor; the controls lane reads its own cursor in the query. */
  ackedSeq: bigint | null
  lastGiven?: bigint
  /** The group's own lane, which leaves control items to the controls lane. */
  groupLane: boolean
}

// TODO(task 10.2): share the lane conditions and the not-withdrawn predicate once the shrink check is retired.
export function selectLanePendingCount(client: PoolClient, lane: LaneFilter) {
  const inbox = agentSessionInbox
  const controlItem = sql`(${inbox.kind}='revision' AND
    (coalesce(${inbox.payload}->'changes','[]'::jsonb) @> '[{"kind":"match_hold"}]'::jsonb
     OR coalesce(${inbox.payload}->'changes','[]'::jsonb) @> '[{"kind":"lot_left"}]'::jsonb))`
  const after = lane.controls
    ? sql`coalesce((SELECT acked_seq FROM public.processing_group_control_cursor WHERE lineage_id=${lane.groupId}),0)`
    : sql`${(lane.ackedSeq ?? 0n).toString()}::bigint`
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ total: count() })
      .from(agentSessionInbox)
      .where(
        and(
          eq(inbox.sessionLineageId, lane.lineageId),
          gt(inbox.seq, after),
          lane.lastGiven !== undefined ? gt(inbox.seq, lane.lastGiven) : undefined,
          lane.controls ? controlItem : lane.groupLane ? not(controlItem) : undefined,
          // Not withdrawn, as `deliverableInboxItem` in the inbox repository.
          sql`NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id = ${agentSessionInbox.id})`,
        ),
      ),
  )
}

export function selectLaneItems(client: PoolClient, lane: LaneFilter, limit: number) {
  const inbox = agentSessionInbox
  const controlItem = sql`(${inbox.kind}='revision' AND
    (coalesce(${inbox.payload}->'changes','[]'::jsonb) @> '[{"kind":"match_hold"}]'::jsonb
     OR coalesce(${inbox.payload}->'changes','[]'::jsonb) @> '[{"kind":"lot_left"}]'::jsonb))`
  const after = lane.controls
    ? sql`coalesce((SELECT acked_seq FROM public.processing_group_control_cursor WHERE lineage_id=${lane.groupId}),0)`
    : sql`${(lane.ackedSeq ?? 0n).toString()}::bigint`
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(agentSessionInbox)
      .where(
        and(
          eq(inbox.sessionLineageId, lane.lineageId),
          gt(inbox.seq, after),
          lane.lastGiven !== undefined ? gt(inbox.seq, lane.lastGiven) : undefined,
          lane.controls ? controlItem : lane.groupLane ? not(controlItem) : undefined,
          // Not withdrawn, as `deliverableInboxItem` in the inbox repository.
          sql`NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id = ${agentSessionInbox.id})`,
        ),
      )
      .orderBy(asc(agentSessionInbox.seq))
      .limit(limit),
  )
}

export function selectWithdrawnOnly(client: PoolClient, lineageId: string) {
  return client.query<{ withdrawn: boolean }>(
    `SELECT count(*) > 0 AND bool_and(w.item_id IS NOT NULL) AS withdrawn
       FROM public.agent_session_inbox i
       LEFT JOIN public.agent_session_inbox_withdrawal w ON w.item_id=i.id
      WHERE i.session_lineage_id=$1
        AND i.seq > coalesce((SELECT c.acked_seq FROM public.agent_session_cursor c
                               WHERE c.session_lineage_id=$1),0)`,
    [lineageId],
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
