import type { BatchAttentionDto, HeaderWorkDto, MatchWorkDto } from '@invimport/contracts'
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

type CountedBatch = NonNullable<HeaderWorkDto['batch_steps']>[number]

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
 * An entry is open while a listed job is, its batch's counts have work, or a session holds a slot.
 * The open batch's Processing goes by its counted rows alone, as its bars do.
 */
export function otherOpenWork(chip: ChipWork) {
  const { data, batchId, view } = chip
  const own = batchId && view.counts ? processingGroup(batchId) : undefined
  const counted = (data.batch_steps ?? [])
    .filter((entry) => hasWorkUnderWay(entry))
    .map((entry) => processingGroup(entry.batch_id))
  const held = data.active_sessions
    .filter((session) => session.occupies_lane)
    .map((session) => processingGroup(session.batch_id))

  const others = new Set([
    ...[...openGroups(data.work), ...counted].filter((group) => group !== own),
    ...held,
    ...(own && view.listed ? [own] : []),
  ])
  for (const group of shownGroups(chip, held)) {
    others.delete(group)
  }
  return others.size
}

/**
 * Whether a batch's counts have work running or waiting. A pause is not work, and neither is a lot
 * no one has started: Match counts it as unsettled under Examine, as it does some lots that wait.
 */
function hasWorkUnderWay({ steps, match_work: match }: CountedBatch) {
  const jobs = Object.values(steps).some(
    (step) => step.running + step.waiting + step.queued + step.questions > 0,
  )
  return jobs || (match !== undefined && matchWaits(match))
}

/** A search, a question or choice for the operator, or a researched lot back with Match. */
function matchWaits({ examine, research, held, open_questions: asked }: MatchWorkDto) {
  const searches = [examine, research].some((own) => own.searching + own.unavailable > 0)
  const choices = held.research.choice + held.images.choice

  return searches || asked + choices + research.unsettled > 0
}

/** The entries the chip already shows: the one its bars draw, and the one its headline is about. */
function shownGroups({ summary, named, batchId, ownShown }: ChipWork, held: string[]) {
  const shown = new Set<string>()
  if (named) {
    shown.add(jobGroup(named))
  }
  if (ownShown && batchId) {
    shown.add(processingGroup(batchId))
  }

  if (summary.heldSlot) {
    // The headline names no batch, so it stands for the slot the bars show, else the batch's own.
    if (!held.some((group) => shown.has(group))) {
      const own = held.find((group) => batchId && group === processingGroup(batchId))
      shown.add(own ?? held[0])
    }
  } else if (summary.importId) {
    shown.add(`import:${summary.importId}`)
  } else if (summary.batchId && summary.subject === 'processing') {
    shown.add(processingGroup(summary.batchId))
  }
  return shown
}
