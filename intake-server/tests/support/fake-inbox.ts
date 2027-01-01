import type { Route } from '@invimport/test-kit/fake-pool'
import type { Row } from './fake-tables.ts'

/** A system notice as `insertRawInboxItem` writes it: with no actor, and naming no session. */
export interface Notice {
  id: unknown
  lineage: unknown
  seq: unknown
  kind: unknown
  payload: unknown
  key: unknown
}

/**
 * The hand-written statements by which `appendSessionInbox` finds a lineage's batch, locks it and
 * adds a system notice. The batch is read at each append; `live` says whether a session can be told.
 */
export function inboxRoutes({
  batch,
  live = () => true,
  append,
}: {
  batch: () => { batch_id: string; stream_id: string; archived: unknown } & Row
  live?: (lineage: unknown) => boolean
  append: (notice: Notice) => void
}): Route[] {
  return [
    // `selectLineageBatchId`
    {
      match: 'SELECT batch_id FROM public.agent_session_lineage WHERE id=$1',
      reply: () => [{ batch_id: batch().batch_id }],
    },
    // `lockBatchShared` reads by key; the job's and the group's rows are locked the same way
    { match: /^SELECT 1 FROM public\.\S+( l)? WHERE (l\.)?id=\$1.*FOR UPDATE$/, reply: () => [] },
    // `selectLineageBatch`
    { match: 'SELECT b.id AS batch_id, b.stream_id', reply: () => [batch()] },
    // `selectLineageLive`
    {
      match: 'SELECT 1 FROM public.agent_session s WHERE s.session_lineage_id=$1',
      reply: ([lineage]) => (live(lineage) ? [{}] : []),
    },
    // `insertRawInboxItem`
    {
      match: 'INSERT INTO public.agent_session_inbox(',
      reply: ([id, lineage, seq, kind, payload, key]) => {
        const value = typeof payload === 'string' ? (JSON.parse(payload) as unknown) : payload
        append({ id, lineage, seq, kind, payload: value, key })
        return []
      },
    },
  ]
}

/** The row a system notice is kept as. */
export const noticeRow = ({ id, lineage, seq, kind, payload, key }: Notice): Row => ({
  id,
  session_lineage_id: lineage,
  seq,
  kind,
  payload,
  idempotency_key: key,
  actor_id: null,
  expected_attempt_id: null,
  source_record_key: null,
  source_capture_revision: null,
  created_at: '2026-01-01 00:00:00+00',
})
