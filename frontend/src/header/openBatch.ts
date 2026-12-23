import type { BatchAttentionDto, HeaderWorkDto } from '@invimport/contracts'
import type { WorkState } from '#/components/ui'
import {
  batchStepCounts,
  jobGroup,
  openGroups,
  hasActiveRow,
  hasWorkUnderWay,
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

/** The open batch has stages to draw: its counts' active rows, else jobs the read lists. */
export function hasOwnWork(
  data: HeaderWorkDto,
  batchId: string,
  view: Pick<OpenBatchView, 'counts' | 'listed'>,
) {
  if (view.counts) {
    return view.listed
  }

  return data.work.some((item) => item.kind === 'processing' && item.batch_id === batchId)
}

/** The other batches whose counts have work under way, listed or not. */
export function countedElsewhere(data: HeaderWorkDto, batchId: string | undefined) {
  return (data.batch_steps ?? [])
    .filter((entry) => entry.batch_id !== batchId && hasWorkUnderWay(entry.steps, entry.match_work))
    .map((entry) => entry.batch_id)
}

/**
 * How many other entries are under way: every open one, less the chip's subject and, for a held
 * slot's headline, its holder. An entry is open while a listed job is, its batch's counts have
 * work, or a session holds a slot. The open batch's Processing goes by its counted rows alone, as
 * its bars do.
 */
export function otherOpenWork(chip: {
  data: HeaderWorkDto
  batchId: string | undefined
  view: Pick<OpenBatchView, 'counts' | 'listed' | 'summary'>
  subject: { batchId: string; run?: WorkItem } | undefined
}) {
  const { data, batchId, view, subject } = chip
  const own = batchId && view.counts ? processingGroup(batchId) : undefined
  const held = data.active_sessions
    .filter((session) => session.occupies_lane)
    .map((session) => processingGroup(session.batch_id))

  const others = new Set([
    ...openGroups(data.work).filter((group) => group !== own),
    ...countedElsewhere(data, own && batchId).map(processingGroup),
    ...held,
    ...(own && view.listed ? [own] : []),
  ])
  if (subject) {
    others.delete(subject.run ? jobGroup(subject.run) : processingGroup(subject.batchId))
  }
  if (view.summary.heldSlot && view.summary.batchId) {
    others.delete(processingGroup(view.summary.batchId))
  }
  return others.size
}
