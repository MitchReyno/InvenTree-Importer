import type { BatchAttentionDto, HeaderWorkDto } from '@invimport/contracts'
import type { WorkState } from '#/components/ui'
import {
  batchStepCounts,
  jobGroup,
  openGroups,
  hasActiveRow,
  mostPressing,
  processingGroup,
  processingSegments,
  type BatchCounts,
  type StageStep,
} from './workSegments'
import { workSummary, type WorkSummary } from './workSummary'

type WorkItem = HeaderWorkDto['work'][number]

export type OpenBatchInput = {
  data: HeaderWorkDto | undefined
  batchId: string | undefined
  batchTitle?: string
  /** The open batch's attention read, when the batch screen has one cached. */
  attention?: BatchAttentionDto
  /** The attention read is newer than the header's, or the header doesn't count the batch. */
  countsFromAttention: boolean
  unavailable: boolean
  fresh: boolean
}

/** Everything the masthead shows about the open batch, decided once from one set of counts. */
export type OpenBatchView = {
  counts: BatchCounts | undefined
  /** The counted rows, in plan order; empty for an uncounted batch. */
  rows: StageStep[]
  /** The batch heading's pill: its most pressing active row, absent with none. */
  pill: WorkState | undefined
  /** The batch has a counted row with work to show, so it is listed and draws its bars. */
  listed: boolean
  summary: WorkSummary
  /** A current read shows a counted row working. */
  spinning: boolean
}

/**
 * The open batch's display from one read of its counts: the newer of the header and attention
 * reads. Its rows decide the bars, heading pill, spinner and headline alike; the header read adds
 * only what the counts don't cover (imports, the lane, coverage), and names agents only when the
 * counts are its own.
 */
export function openBatchView(input: OpenBatchInput): OpenBatchView {
  const { data, batchId, fresh } = input
  const counts = batchStepCounts(
    data,
    batchId,
    input.countsFromAttention ? input.attention : undefined,
  )
  const rows = counts ? processingSegments([], counts, counts.paused) : []
  const active = rows.map((row) => row.state)
  const summary = workSummary({
    data,
    batchId,
    batchTitle: input.batchTitle,
    counts,
    unavailable: input.unavailable,
    fresh,
  })

  return {
    counts,
    rows,
    pill: hasActiveRow(rows) ? mostPressing(active) : undefined,
    listed: hasActiveRow(rows),
    summary,
    spinning: fresh && active.includes('working'),
  }
}

type ChipWork = {
  data: HeaderWorkDto
  summary: WorkSummary
  /** The batch the chip describes: the open one, else the headline's, with its counts if any. */
  batchId: string | undefined
  view: Pick<OpenBatchView, 'counts' | 'listed'>
  /** The job whose bars the chip draws. */
  named: WorkItem | undefined
  /** The chip draws the batch's counted bars with no job of its own listed. */
  ownShown: boolean
}

/**
 * How many other entries are under way: every open one, less those the headline and bars show.
 * An entry is open while a listed job is, or a session holds a slot; a counted batch's Processing
 * goes by its counted rows instead of its listed jobs.
 */
export function otherOpenWork(chip: ChipWork) {
  const { data, batchId, view, named } = chip
  const own = batchId && processingGroup(batchId)
  const listed = openGroups(data.work)
  const counted = view.counts ? listed.filter((group) => group !== own) : listed
  const held = data.active_sessions
    .filter((session) => session.occupies_lane)
    .map((session) => processingGroup(session.batch_id))

  const others = new Set([...counted, ...held])
  if (own && view.counts && view.listed) {
    others.add(own)
  }

  const shown = [
    named && jobGroup(named),
    chip.ownShown ? own : undefined,
    headlineGroup(chip, held),
  ]
  for (const group of shown) {
    if (group) {
      others.delete(group)
    }
  }
  return others.size
}

/** The entry the headline alone stands for: a held slot, or Processing with no job to draw. */
function headlineGroup({ summary, named, batchId }: ChipWork, held: string[]) {
  if (summary.heldSlot) {
    return held.find((group) => batchId && group === processingGroup(batchId)) ?? held[0]
  }
  if (named || !summary.batchId || summary.subject === 'import') {
    return undefined
  }
  return processingGroup(summary.batchId)
}
