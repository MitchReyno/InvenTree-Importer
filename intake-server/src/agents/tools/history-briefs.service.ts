import type { PoolClient } from 'pg'
import type {
  SealedBriefDto,
  SessionHistoryBriefDto,
  SessionHistoryBriefRefDto,
} from '@invimport/contracts'
import { sealedBriefPage } from '#/processing/brief/brief-pages.service.ts'
import { withoutRemovedMedia } from '#/processing/brief/brief-removal.service.ts'

/** A `/7` attempt's sealed brief, where its input keeps it, and when the attempt was queued. */
export interface AttemptBrief {
  attemptId: string
  inputId: string
  queuedAt: string
  brief: SealedBriefDto
  /** Each lot's brief, in the session's lot order, in a session of several lots read whole. */
  lots?: readonly LotBrief[]
}

/** One lot's sealed brief in a session of several. */
export interface LotBrief {
  jobId: string
  lotId: string
  brief: SealedBriefDto
}

const MAX_SECTION_COUNT = 100_000

/** Each section's count over every lot, in the first lot's section order. */
function sectionTotals(lots: readonly LotBrief[]) {
  const totals = new Map<SealedBriefDto['sections'][number]['name'], number>()
  for (const { brief } of lots) {
    for (const { name, count } of brief.sections) {
      totals.set(name, Math.min(MAX_SECTION_COUNT, (totals.get(name) ?? 0) + count))
    }
  }
  return [...totals].map(([name, count]) => ({ name, count }))
}

/**
 * The bounds of one history page, as the times of the rows at its edges. Rows page by their full
 * position (time, stream, attempt, sequence); a brief needs only the time, since it sorts before
 * every row at its own.
 */
export interface PageSpan {
  /** The time of the cursor's row, the oldest of the newer page. Absent for the newest page. */
  before?: string
  /** The time of the page's oldest row while older rows remain on further pages. */
  oldest?: string
}

/**
 * Whether a brief belongs on a page. A brief sorts before every row at its attempt's queue time,
 * so it is older than a row at the same time: it is on the page when the cursor's row is at or
 * after it, and the page's oldest row before it, or no page follows.
 */
function onPage(queuedAt: string, span: PageSpan) {
  const belowCursor = span.before === undefined || queuedAt <= span.before
  const aboveOldest = span.oldest === undefined || queuedAt > span.oldest
  return belowCursor && aboveOldest
}

/**
 * Where the briefs of the `/7` attempts queued within the page's span sit, newest first, with
 * each one's stage and sealed section counts from the manifest the page already decodes. A page
 * fetches no stored brief page and returns no entries.
 */
export function historyBriefRefs(
  attempts: readonly AttemptBrief[],
  span: PageSpan,
): SessionHistoryBriefRefDto[] {
  return attempts
    .filter((attempt) => onPage(attempt.queuedAt, span))
    .map((attempt) => ({
      attempt_id: attempt.attemptId,
      at: attempt.queuedAt,
      stage: attempt.brief.stage,
      sections: attempt.lots ? sectionTotals(attempt.lots) : attempt.brief.sections,
      ...(attempt.lots
        ? {
            lot_briefs: attempt.lots.map((lot) => ({
              job_id: lot.jobId,
              lot_id: lot.lotId,
              sections: lot.brief.sections,
            })),
          }
        : {}),
    }))
}

/**
 * Every page of an attempt's sealed brief, from the manifest and the input's page store, without
 * what concerns evidence removed since, as a session's read tools serve it, with its sealed
 * sections.
 */
export async function attemptBrief(
  client: PoolClient,
  batchId: string,
  attempt: AttemptBrief,
): Promise<SessionHistoryBriefDto> {
  const { brief } = attempt
  const sealedEntries = []
  for (const page of brief.pages) {
    sealedEntries.push(...(await sealedBriefPage(client, attempt.inputId, brief, page.index)))
  }
  const entries = await withoutRemovedMedia(client, batchId, sealedEntries)
  return {
    attempt_id: attempt.attemptId,
    at: attempt.queuedAt,
    brief: {
      schema_version: brief.schema_version,
      stage: brief.stage,
      lot_id: brief.lot_id,
      revision: brief.revision,
      sections: brief.sections,
      entries,
    },
  }
}
