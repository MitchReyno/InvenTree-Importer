import type { BatchAttentionDto, HeaderWorkDto } from '@invimport/contracts'
import type { WorkState } from '#/components/ui'
import {
  batchStepCounts,
  jobGroup,
  otherOpenJobs,
  hasActiveRow,
  mostPressing,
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

/**
 * Work under way apart from the job the chip names: the header's imports and other batches, and the
 * open batch's Processing only when its counted rows are active, whatever the header still lists.
 */
export function otherOpenWork(
  view: Pick<OpenBatchView, 'counts' | 'listed'>,
  work: WorkItem[],
  batchId: string | undefined,
  named: WorkItem | undefined,
  /** The chip shows the open batch's counted bars with no job of its own listed. */
  ownShown = false,
  /** Batches other than the one shown with a session holding a slot. */
  heldBatches: readonly string[] = [],
) {
  if (!batchId || !view.counts) {
    return otherOpenJobs(work, named, heldBatches)
  }
  const own = `processing:${batchId}`
  const others = otherOpenJobs(
    work.filter((item) => jobGroup(item) !== own),
    named,
    heldBatches,
  )
  const ownNamed = ownShown || (!!named && jobGroup(named) === own)

  return others + (view.listed && !ownNamed ? 1 : 0)
}
