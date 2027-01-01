import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm'
import { queryDatabase } from '#/db/database.ts'
import { processingAttempts, processingJobs } from '#/processing/schema.ts'
import { identityFailuresSql } from '../inputs.repository.ts'
import { processingMatches } from './schema.ts'

/**
 * Whether Match holds the lot stage of a `processing_job` row in the outer query: a search is
 * pending, a question or Something else holds the lot, its last search couldn't run, the
 * stage waits, the outcome in force skips it, Capture no longer binds the lot as Match saw it,
 * or the stage's current attempt was sealed under another outcome or binding. Such a session waits at its claim, so queue scans pass over it.
 */
export function matchHolds(db: ReturnType<typeof queryDatabase>): SQL {
  return sql`(${unseenSealed()} OR EXISTS (${db
    .select({ lotId: processingMatches.lotId })
    .from(processingMatches)
    .where(
      and(
        eq(processingMatches.lotId, processingJobs.subjectId),
        or(
          sql`${processingMatches.searchGeneration} > ${processingMatches.settledGeneration}`,
          inArray(processingMatches.state, ['question', 'held', 'unavailable']),
          sql`${processingJobs.stage} = ANY(${processingMatches.waits})`,
          // The outcome in force skips the stage, so its session never runs again, or holds it,
          // as Images while Research identifies the lot.
          sql`EXISTS (SELECT 1 FROM public.processing_match_outcome o
                      WHERE o.lot_id=${processingMatches.lotId}
                        AND o.revision=${processingMatches.outcomeRevision}
                        AND convert_from(o.outcome_bytes,'UTF8')::jsonb #>> ARRAY[${processingJobs.stage}::text,'mode'] IN ('skipped','waiting'))`,
          // The outcome in force wasn't decided for the lot's identity revision and key set now.
          sql`EXISTS (SELECT 1 FROM public.processing_match_outcome o
                      WHERE o.lot_id=${processingMatches.lotId}
                        AND o.revision=${processingMatches.outcomeRevision}
                        AND (o.identity_revision IS DISTINCT FROM ${processingMatches.identityRevision}
                          OR o.keys_digest IS NULL
                          OR o.keys_digest IS DISTINCT FROM (
                            SELECT s.keys_digest FROM public.processing_match_search s
                            WHERE s.lot_id=${processingMatches.lotId}
                              AND s.generation=${processingMatches.settledGeneration})))`,
          // Research's amendment or match note waits for the writer loop.
          sql`EXISTS (SELECT 1 FROM public.processing_identity_work w
                      WHERE w.lot_id=${processingMatches.lotId}
                        AND NOT EXISTS (SELECT 1 FROM public.processing_identity_work_settlement ws
                                        WHERE ws.proposal_id=w.proposal_id))`,
          // Capture no longer binds the lot as Match last saw it: a search is due.
          sql`public.processing_match_binding(${processingMatches.lotId}) IS DISTINCT FROM ${processingMatches.binding}`,
          // The stage's current attempt works under another outcome (the mode it last acknowledged,
          // else the one it was sealed with) with no current `match` item to deliver, or was sealed
          // under another binding.
          sql`EXISTS (SELECT 1 FROM public.processing_lot_work w
                      JOIN public.processing_input i ON i.id=w.input_id
                      CROSS JOIN LATERAL (SELECT convert_from(i.manifest_bytes,'UTF8')::jsonb->'match' AS sealed) m
                      LEFT JOIN LATERAL (
                        SELECT pm.outcome_revision, pm.binding FROM public.processing_attempt_mode pm
                        WHERE pm.attempt_id=w.attempt_id AND pm.applied AND pm.lot_id=w.lot_id
                        ORDER BY pm.acknowledged_at DESC, pm.inbox_item_id DESC LIMIT 1) ap ON true
                      WHERE w.job_id=${processingJobs.id} AND ((COALESCE(ap.outcome_revision::text, m.sealed #>> '{outcome,revision}')
                                IS DISTINCT FROM ${processingMatches.outcomeRevision}::text
                              OR COALESCE(ap.binding, m.sealed->'binding')
                                IS DISTINCT FROM public.processing_match_binding(${processingMatches.lotId}))
                          AND NOT ${currentMatchItem()}))`,
        ),
      ),
    )}))`
}

/**
 * Lot work sealed without a Match outcome (queued before Match saw the lot), which waits at
 * its claim whether or not Match has seen the lot.
 */
function unseenSealed(): SQL {
  return sql`(${processingJobs.stage} IN ('research','images') AND EXISTS (
    SELECT 1 FROM public.processing_lot_work w
    JOIN public.processing_input i ON i.id=w.input_id
    CROSS JOIN LATERAL (SELECT convert_from(i.manifest_bytes,'UTF8')::jsonb AS manifest) m
    WHERE w.job_id=${processingJobs.id}
      AND (m.manifest #>> '{match,outcome,revision}') IS NULL))`
}

/**
 * An unacknowledged `match` item on the stage's lineage naming the lot's current search, outcome
 * and identity revision: delivering it ends the wait, so the session isn't passed over.
 */
function currentMatchItem(): SQL {
  return sql`EXISTS (
    SELECT 1 FROM public.agent_session_inbox x
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(x.payload->'changes')='array' THEN x.payload->'changes' ELSE '[]'::jsonb END
    ) AS c(change)
    WHERE x.session_lineage_id=${processingJobs.id} AND x.kind='revision'
      AND x.seq > COALESCE((SELECT k.acked_seq FROM public.agent_session_cursor k
                            WHERE k.session_lineage_id=${processingJobs.id}), 0)
      AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id=x.id)
      AND c.change->>'kind'='match' AND c.change ? 'mode'
      AND c.change->>'lot_id'=${processingMatches.lotId}::text
      AND c.change->>'to'=${processingMatches.outcomeRevision}::text
      AND c.change->>'generation'=${processingMatches.settledGeneration}::text
      AND c.change->>'identity_revision'=${processingMatches.identityRevision}::text)`
}

/**
 * `lotMayRun` for the `processing_job` row in the outer query. `failures` gives the parts of the
 * lot's identity that aren't current.
 */
export function lotMayRunSql(db: ReturnType<typeof queryDatabase>, failures: SQL): SQL {
  const behind = db
    .select({ lotId: processingMatches.lotId })
    .from(processingMatches)
    .where(
      and(
        eq(processingMatches.lotId, processingJobs.subjectId),
        sql`(SELECT COALESCE(ap.identity_revision::text, m.sealed->>'identity_revision')
             FROM public.processing_lot_work w
             JOIN public.processing_input i ON i.id=w.input_id
             CROSS JOIN LATERAL (SELECT convert_from(i.manifest_bytes,'UTF8')::jsonb->'match' AS sealed) m
             LEFT JOIN LATERAL (
               SELECT pm.identity_revision FROM public.processing_attempt_mode pm
               WHERE pm.attempt_id=w.attempt_id AND pm.applied AND pm.lot_id=w.lot_id
               ORDER BY pm.acknowledged_at DESC, pm.inbox_item_id DESC LIMIT 1) ap ON true
             WHERE w.job_id=${processingJobs.id})
            IS DISTINCT FROM ${processingMatches.identityRevision}::text`,
        // A revision the lineage's own amendment made is one it works under.
        sql`NOT EXISTS (SELECT 1 FROM public.processing_identity_work w
                        JOIN public.processing_identity_work_settlement s ON s.proposal_id=w.proposal_id
                        WHERE w.lot_id=${processingMatches.lotId} AND w.lineage_id=${processingJobs.id}
                          AND s.outcome='merged' AND s.identity_revision=${processingMatches.identityRevision})`,
        sql`NOT (${matchItemsApply()} AND ${currentMatchItem()})`,
      ),
    )
  return sql`(NOT EXISTS (${failures}) AND NOT EXISTS (${behind}))`
}

/** Whether the lot's `match` items can apply now at all, as `itemCurrent` says. */
function matchItemsApply(): SQL {
  return sql`(${processingMatches.searchGeneration} <= ${processingMatches.settledGeneration}
    AND ${processingMatches.state} NOT IN ('question','held','unavailable')
    AND NOT EXISTS (SELECT 1 FROM public.processing_identity_work w
                    WHERE w.lot_id=${processingMatches.lotId}
                      AND NOT EXISTS (SELECT 1 FROM public.processing_identity_work_settlement ws
                                      WHERE ws.proposal_id=w.proposal_id)))`
}

/**
 * Whether the `processing_attempt` row in the outer query has work Match lets run: for a lot
 * group, any active lot that Match doesn't hold; otherwise its job's stage, as `matchHolds`.
 * The outer query joins `processing_job` for the attempt's own job.
 */
export function attemptNotHeld(
  db: ReturnType<typeof queryDatabase>,
  { slotOrder = false }: { slotOrder?: boolean } = {},
): SQL {
  // The worker can still claim a lot whose identity's basis broke, to repair it. Only work that can
  // take a slot has priority over a newer session when that newer session asks for a slot.
  const failures = sql.raw(identityFailuresSql('processing_job.subject_id'))
  const eligible = slotOrder
    ? sql`NOT ${matchHolds(db)} AND ${lotMayRunSql(db, failures)}`
    : sql`(WITH failures AS (${failures})
           SELECT (NOT ${matchHolds(db)} AND ${lotMayRunSql(db, sql`SELECT 1 FROM failures`)})
              OR EXISTS (SELECT 1 FROM failures f WHERE NOT EXISTS (
                SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=f.id)))`
  return sql`CASE WHEN EXISTS (SELECT 1 FROM public.processing_lot_group g WHERE g.attempt_id = ${processingAttempts.id})
    THEN EXISTS (SELECT 1 FROM public.processing_attempt_lot gm
                 JOIN ${processingJobs} ON ${processingJobs.id} = gm.job_id
                 WHERE gm.attempt_id = ${processingAttempts.id} AND gm.state = 'active'
                   AND (${eligible}))
    ELSE NOT ${matchHolds(db)} END`
}
