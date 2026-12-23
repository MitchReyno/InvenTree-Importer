import type { HeaderWorkDto } from '@invimport/contracts'
import type { ProgressStep } from '#/components/ui'
import { hasOwnWork, otherOpenWork, type OpenBatchView } from './openBatch'
import {
  batchPaused,
  batchStepCounts,
  isMatchBatch,
  jobState,
  processingProgress,
  processingSegments,
  segmentSteps,
  withoutFailures,
} from './workSegments'
import type { WorkSummary } from './workSummary'

type WorkItem = HeaderWorkDto['work'][number]

/** The one thing the chip is about: a batch's Processing, or one import run. */
export type ChipSubject = { batchId: string; run?: WorkItem }

/** What the chip shows beside its headline, all about the headline's own subject. */
export type ChipView = {
  subject: ChipSubject | undefined
  segments: ProgressStep[]
  /** One of the subject's steps is working now, in a current read. */
  running: boolean
  /** The subject has a listed agent job. */
  agents: boolean
  progress: string
  /** Every other entry under way. */
  more: number
}

const NOTHING: ChipView = {
  subject: undefined,
  segments: [],
  running: false,
  agents: false,
  progress: '',
  more: 0,
}

/**
 * The chip's bars, spinner, progress and "+N", chosen once from its headline. A headline names one
 * subject and everything beside it is that subject's; the rest of the work under way is the "+N".
 */
export function chipView(input: {
  data: HeaderWorkDto | undefined
  batchId: string | undefined
  view: Pick<OpenBatchView, 'counts' | 'rows' | 'listed' | 'summary'>
  fresh: boolean
}): ChipView {
  const { data, batchId, view, fresh } = input
  if (!data || !fresh) {
    return NOTHING
  }

  const subject = subjectOf(data, batchId, view)
  const more = otherOpenWork({ data, batchId, view, subject })
  if (!subject) {
    return { ...NOTHING, more }
  }
  if (subject.run) {
    const segments = segmentSteps(subject.run)
    return { ...NOTHING, subject, segments, running: anyWorking(segments), more }
  }

  const jobs = data.work.filter(
    (item) => item.kind === 'processing' && item.batch_id === subject.batchId,
  )
  // Outside a batch the bars leave failures out, as the headline does.
  const drawn = batchId ? jobs : jobs.filter((item) => jobState(item) !== 'failed')
  const own = subject.batchId === batchId ? view.counts : undefined
  const listed = batchStepCounts(data, subject.batchId, undefined)
  const counts = own ?? (listed && !batchId ? withoutFailures(listed) : listed)
  // With neither counts nor a listed job, only its session is known, which draws no stages.
  const segments = own
    ? view.rows
    : counts || jobs.length
      ? processingSegments(
          drawn,
          counts,
          batchPaused(data, subject.batchId, counts),
          [],
          isMatchBatch(data, subject.batchId),
        )
      : []

  return {
    subject,
    segments,
    running: anyWorking(segments),
    agents: jobs.length > 0,
    progress: processingProgress(counts),
    more,
  }
}

function anyWorking(segments: ProgressStep[]) {
  return segments.some((step) => step.state === 'working')
}

/** The headline's subject. One that names no work is about the open batch, else a held slot. */
function subjectOf(
  data: HeaderWorkDto,
  batchId: string | undefined,
  view: Pick<OpenBatchView, 'counts' | 'listed' | 'summary'>,
): ChipSubject | undefined {
  const summary: WorkSummary = view.summary
  if (summary.importId) {
    const run = data.work.find((item) => item.id === summary.importId)
    return run && { batchId: run.batch_id, run }
  }
  if (summary.subject === 'processing' && summary.batchId) {
    return { batchId: summary.batchId }
  }
  if (batchId && hasOwnWork(data, batchId, view)) {
    return { batchId }
  }

  return summary.heldSlot && summary.batchId ? { batchId: summary.batchId } : undefined
}
