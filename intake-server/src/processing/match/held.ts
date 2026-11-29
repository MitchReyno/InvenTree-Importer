import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm'
import { queryDatabase } from '#/db/database.ts'
import { processingJobs } from '#/processing/schema.ts'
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
          // The outcome in force skips the stage, so its session never runs again.
          sql`EXISTS (SELECT 1 FROM public.processing_match_outcome o
                      WHERE o.lot_id=${processingMatches.lotId}
                        AND o.revision=${processingMatches.outcomeRevision}
                        AND convert_from(o.outcome_bytes,'UTF8')::jsonb #>> ARRAY[${processingJobs.stage}::text,'mode'] = 'skipped')`,
          // Capture no longer binds the lot as Match last saw it: a search is due.
          sql`public.processing_match_binding(${processingMatches.lotId}) IS DISTINCT FROM ${processingMatches.binding}`,
          // The stage's current attempt was sealed under another outcome or binding.
          sql`EXISTS (SELECT 1 FROM public.processing_attempt a
                      JOIN public.processing_input i ON i.id=a.input_id
                      CROSS JOIN LATERAL (SELECT convert_from(i.manifest_bytes,'UTF8')::jsonb->'match' AS sealed) m
                      WHERE a.id=${processingJobs.currentAttemptId} AND m.sealed IS NOT NULL
                        AND ((m.sealed #>> '{outcome,revision}') IS DISTINCT FROM ${processingMatches.outcomeRevision}::text
                          OR (m.sealed->'binding') IS DISTINCT FROM public.processing_match_binding(${processingMatches.lotId})))`,
        ),
      ),
    )}))`
}

/**
 * `/7` lot work sealed without a Match outcome (queued before Match, with or without its `match`
 * field), which waits at its claim whether or not Match has seen the lot.
 */
function unseenSealed(): SQL {
  return sql`(${processingJobs.stage} IN ('research','images') AND EXISTS (
    SELECT 1 FROM public.processing_attempt a
    JOIN public.processing_input i ON i.id=a.input_id
    CROSS JOIN LATERAL (SELECT convert_from(i.manifest_bytes,'UTF8')::jsonb AS manifest) m
    WHERE a.id=${processingJobs.currentAttemptId}
      AND (m.manifest->>'schema_version' = 'bench-intake-input/7' OR m.manifest ? 'match')
      AND (m.manifest #>> '{match,outcome,revision}') IS NULL))`
}
