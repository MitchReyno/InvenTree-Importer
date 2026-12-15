import { useId } from 'react'
import styled from 'styled-components'

import type { HeaderWorkDto } from '@invimport/contracts'

import {
  AiMark,
  media,
  ProgressSegments,
  Skeleton,
  Spinner,
  VisuallyHidden,
  visuallyHidden,
  WORK_STATE,
  type WorkState,
} from '#/components/ui'
import { useServerScope } from '#/context'
import { observationFresh, preferredWork } from '#/header/observations'
import { openBatchView, otherOpenWork } from '#/header/openBatch'
import { useCachedBatchReads } from '#/header/useCachedBatchReads'
import {
  batchPaused,
  batchStepCounts,
  hasActiveRow,
  isMatchBatch,
  jobGroup,
  processingProgress,
  processingSegments,
  segmentSteps,
  slotHeld,
} from '#/header/workSegments'
import { type WorkSummary } from '#/header/workSummary'
import { serverQueryKey } from '#/queries/scope'
import { useReadAfterHint, useReadAfterLoss, useReadNewer } from '#/queries/useReadAfterHint'
import { color, radius, space, typeVar } from '#/theme/generated/tokens'

import { ActivityPopover } from './ActivityPopover'
import { HeaderDisclosure } from './HeaderDisclosure'

interface Props {
  data?: HeaderWorkDto
  batchId?: string
  unavailable: boolean
  now: number
  /**
   * `phone` reads the step states into the description, since the labels are hidden there;
   * `condensed` is the sticky phone row's copy: the mark and spinner only, with no live region.
   */
  layout?: 'bar' | 'phone' | 'condensed'
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * The masthead's background-work pill: who is working and how far each step is. Inside a batch it
 * leaves out the batch's title and its questions, which the batch header already shows.
 */
export function ActivityIndicator({
  data,
  batchId,
  unavailable,
  now,
  layout = 'bar',
  open,
  onOpenChange,
}: Props) {
  const ids = useId()
  const cached = useCachedBatchReads(batchId)
  const scope = useServerScope()
  const workKey = serverQueryKey(scope, 'header-work', batchId ?? 'all')
  // Without live coverage the read that drew the pill can't stand for now until one started after
  // the loss lands; a plain hint only stops the bars, since its reread follows at once.
  const afterLoss = useReadAfterLoss(workKey)
  const fresh = !unavailable && !!data && afterLoss && observationFresh(data.observed_at, now)
  const attentionKey =
    batchId && cached.revision
      ? serverQueryKey(scope, 'attention', batchId, cached.revision)
      : undefined
  const workAfterHint = useReadAfterHint(workKey, 'shown')
  const attentionAfterHint = useReadAfterHint(attentionKey, 'shown')
  // The open batch's counts come from whichever read is newer, else from attention when the
  // header doesn't count the batch.
  const attentionNewer = useReadNewer(attentionKey, workKey)
  const headerCounts = !!data?.batch_steps?.some((entry) => entry.batch_id === batchId)
  const countsFromAttention = !!cached.attention && (attentionNewer || !headerCounts)
  // Bars move only while the reads that drew them started after the newest change the app heard of.
  const moving = fresh && workAfterHint && (!countsFromAttention || attentionAfterHint)
  // The open batch's display, decided once from its counts; the popover derives the same.
  const view = openBatchView({
    data,
    batchId,
    batchTitle: cached.title,
    attention: cached.attention,
    countsFromAttention,
    unavailable,
    fresh,
  })
  const summary = view.summary
  // The open batch's counted Processing work, Match's or jobs awaiting a claim, is shown first.
  const openMatch = !!batchId && view.listed
  const preferred = shownWork(data, batchId, summary, openMatch, !!view.counts)
  const ownBatch = !!batchId && preferred?.batch_id === batchId
  // Outside its batch the pill names the batch it shows, from that batch's cached read.
  const shown = useCachedBatchReads(ownBatch ? undefined : preferred?.batch_id)
  // The open batch's questions and progress, unless the pill names another batch's work.
  const attention = batchId && (!preferred || ownBatch) ? cached.attention : undefined
  // Each retained Processing job is one step, so the pill reads all of the batch's jobs.
  const jobs =
    fresh && data && preferred
      ? data.work.filter((item) => jobGroup(item) === jobGroup(preferred))
      : []
  const idle = summary.idle
  const headline = summary.headline
  const name = summaryName(summary, batchId, preferred && !ownBatch ? shown.title : undefined)
  // Processing work is agent work, so a fresh desktop pill for it leads with the AI mark. The phone
  // button is the agents status button, so it always carries it.
  const showMark = layout !== 'bar' || (fresh && preferred?.kind === 'processing')
  // With no work of its own listed, the open batch's Match work still draws its Processing bars.
  // Outside a batch, a counted batch's Processing headline with no job of its own listed draws
  // that batch's bars, as the open batch's does.
  const awayCounted = !batchId && !preferred && summary.subject === 'processing'
  const matchOnly = !preferred && (openMatch || awayCounted)
  const barsBatch = matchOnly ? (batchId ?? summary.batchId) : preferred?.batch_id
  const counts = batchStepCounts(data, barsBatch, countsFromAttention ? attention : undefined)
  // The open batch's counted bars are the view's rows, the same as its headline's.
  const ownCounted = barsBatch === batchId && !!view.counts
  const segments =
    ownCounted && (preferred?.kind === 'processing' || matchOnly)
      ? view.rows
      : (preferred?.kind === 'processing' || matchOnly) && barsBatch
        ? processingSegments(
            jobs,
            counts,
            batchPaused(data, barsBatch, counts),
            [],
            isMatchBatch(data, barsBatch),
          )
        : preferred
          ? segmentSteps(preferred)
          : []
  // Only steps actually running spin, and only while the read is current; counted bars spin from
  // the view's rows.
  const running =
    ownCounted && (preferred?.kind === 'processing' || matchOnly)
      ? view.spinning
      : fresh &&
        (preferred?.kind === 'processing' || matchOnly
          ? segments.some((step) => step.state === 'working')
          : jobs.some((item) => item.steps.some((step) => step.state === 'running')))
  const progress =
    fresh && (preferred?.kind === 'processing' || matchOnly) ? processingProgress(counts) : ''
  // Away from a batch, the headline's batch's Processing counts as other work from its counted rows
  // whichever work leads, as the open batch's does.
  const awayCounts = batchId ? undefined : batchStepCounts(data, summary.batchId, undefined)
  const awayView = awayCounts && {
    counts: awayCounts,
    listed: hasActiveRow(processingSegments([], awayCounts, awayCounts.paused)),
  }
  const more =
    fresh && data
      ? awayView
        ? otherOpenWork(awayView, data.work, summary.batchId, preferred, matchOnly)
        : otherOpenWork(view, data.work, batchId, preferred, matchOnly)
      : 0
  const compact = !fresh
    ? compactWord(unavailable, !!data)
    : // A counted batch's rows say what it is doing; a held lane is said apart from them.
      // TODO(#590): only the counted open batch is exempt; away from it a slot holder still relabels.
      compactSummaryWord(summary, !ownCounted && !!preferred && slotHeld(preferred))
  // A held slot outranks the spinner on the phone pill, where its word stands in for the labels.
  const held = fresh && compact === 'Slot held'
  const showSegments = fresh && (!!preferred || matchOnly) && layout !== 'condensed'
  const stepWords = segments
    .map((step) => `${step.label}: ${WORK_STATE[step.state].word.toLowerCase()}`)
    .join(', ')
  const describedBy = [
    `${ids}-headline`,
    name ? `${ids}-name` : '',
    progress ? `${ids}-progress` : '',
    more ? `${ids}-more` : '',
    showSegments && layout === 'phone' ? `${ids}-steps` : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <HeaderDisclosure
      label="Workflow activity"
      title="Workflow details"
      variant="activity"
      active={!idle}
      describedBy={describedBy}
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        <>
          {showMark && <AiMark size="sm" />}
          {fresh && summary.state && summary.state !== 'working' && (
            <Glyph aria-hidden="true" $state={summary.state}>
              {WORK_STATE[summary.state].glyph}
            </Glyph>
          )}
          {running && (
            // At phone width a held slot's or an urgent headline's word takes the spinner's place.
            <SpinnerSlot data-held={held || (fresh && urgent(summary))}>
              <Spinner />
            </SpinnerSlot>
          )}
          <Labels data-compact="visually-hidden">
            {layout === 'condensed' ? (
              <b id={`${ids}-headline`}>{headline}</b>
            ) : (
              <b id={`${ids}-headline`} role="status" aria-live="polite">
                {headline}
              </b>
            )}
            {name && <Name id={`${ids}-name`}>{name}</Name>}
          </Labels>
          {/* At phone width a read that is not current says so first, then the spinner or the
              job's word, beside the step segments. */}
          {/* Before the first read, a skeleton holds the word's place. */}
          {compact === undefined ? (
            <ShortSkeleton aria-hidden="true" data-reading="">
              <Skeleton width={space[12]} height={space[4]} />
            </ShortSkeleton>
          ) : (
            (!fresh || !running || held || urgent(summary)) && (
              <ShortText aria-hidden="true" data-short={compact} />
            )
          )}
          {showSegments && (
            <Segments data-named={fresh && urgent(summary)}>
              <ProgressSegments steps={segments} still={!moving} />
            </Segments>
          )}
          {showSegments && layout === 'phone' && (
            <VisuallyHidden id={`${ids}-steps`}>{stepWords}</VisuallyHidden>
          )}
          {fresh && (!!preferred || matchOnly) && (
            <WideOnly>
              {progress && <Current id={`${ids}-progress`}>{progress}</Current>}
              {more > 0 && (
                <More>
                  <span aria-hidden="true">+{more}</span>
                  <VisuallyHidden id={`${ids}-more`}>
                    {more} more {more === 1 ? 'job' : 'jobs'}
                  </VisuallyHidden>
                </More>
              )}
            </WideOnly>
          )}
        </>
      }
    >
      <ActivityPopover
        data={data}
        batchId={batchId}
        batchTitle={cached.title}
        attention={cached.attention}
        unavailable={unavailable}
        fresh={fresh}
        moving={moving}
        countsFromAttention={countsFromAttention}
      />
    </HeaderDisclosure>
  )
}

/**
 * The work the pill's segments show. Outside a batch it is only the headline's batch's work, so a
 * name, spinner and segments never come from another batch; a batch with only sessions shows none.
 */
function shownWork(
  data: HeaderWorkDto | undefined,
  batchId: string | undefined,
  summary: WorkSummary,
  openMatch = false,
  /** The open batch's counts decide its Processing, so its listed jobs can't be named for it. */
  ownCounted = false,
) {
  // An open batch with Match work keeps the pill on its own Processing stages: its listed
  // Processing jobs if any, else its Match work alone. An import or another batch never takes it.
  if (batchId && openMatch) {
    const own = (data?.work ?? []).filter(
      (item) => item.batch_id === batchId && item.kind === 'processing',
    )
    return own.length && data ? preferredWork({ ...data, work: own }, batchId) : undefined
  }
  // TODO(#589): an import headline's `importId` isn't honoured here, so another run can draw the bars.
  if (batchId && data && ownCounted) {
    const others = data.work.filter(
      (item) => !(item.batch_id === batchId && item.kind === 'processing'),
    )
    return preferredWork({ ...data, work: others }, batchId)
  }
  if (batchId || !data) {
    return preferredWork(data, batchId)
  }
  if (!summary.batchId) {
    return undefined
  }
  // A counted batch's headline names its subject, so the bars show that work, not another kind.
  if (summary.importId) {
    return data.work.find((item) => item.id === summary.importId)
  }
  const own = data.work.filter(
    (item) =>
      item.batch_id === summary.batchId && (!summary.subject || item.kind === summary.subject),
  )

  return own.length ? preferredWork({ ...data, work: own }, summary.batchId) : undefined
}

/**
 * The line under the headline: inside a batch, what else needs attention, or the batch whose work
 * the segments show when it is not the open one; outside one, the batch the pill names.
 */
function summaryName(summary: WorkSummary, batchId: string | undefined, shownTitle?: string) {
  if (batchId) {
    return summary.detail ?? shownTitle ?? ''
  }

  return summary.state ? (shownTitle ?? 'Application-wide') : ''
}

/** A failure, a wait or an incomplete read keeps its word on the phone pill beside a spinner. */
function urgent(summary: WorkSummary) {
  return (
    summary.state === 'failed' ||
    summary.state === 'waiting_for_you' ||
    summary.headline === 'Status incomplete'
  )
}

/** One short word for the phone pill: the summary's state, or a held slot's. */
function compactSummaryWord(summary: WorkSummary, held: boolean) {
  if (summary.idle) {
    return 'Idle'
  }
  if (held && !urgent(summary)) {
    return 'Slot held'
  }
  // A failure or a wait names its step and count beside its glyph, as the full headline does.
  if (summary.short) {
    return summary.short
  }
  if (summary.state) {
    return WORK_STATE[summary.state].word
  }

  return summary.headline === 'Status incomplete' ? 'Incomplete' : 'Active'
}

/**
 * At phone width the labels hide, so a workflow read that is not current names its state; one not
 * read yet has no word.
 */
function compactWord(unavailable: boolean, loaded: boolean) {
  if (unavailable) {
    return 'Unavailable'
  }

  return loaded ? 'Stale' : undefined
}

const GLYPH_COLOR: Partial<Record<WorkState, string>> = {
  failed: color.bad,
  waiting_for_you: color.warn,
}

/** The headline state's glyph, so a failure or a wait reads without its colour. */
const Glyph = styled.span<{ $state: WorkState }>`
  font-weight: ${typeVar.pill.weight};
  color: ${(props) => GLYPH_COLOR[props.$state] ?? color.muted};
`

const Labels = styled.span`
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-width: 260px;
  line-height: 1.15;
  text-align: left;
  b {
    font-size: ${typeVar.pill.size};
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  ${media.compact} {
    ${visuallyHidden}
  }
`

const Name = styled.span`
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: ${typeVar.label.size};
  color: ${color.muted};
`

const Current = styled.span`
  font-size: ${typeVar.label.size};
  color: ${color.muted};
  white-space: nowrap;
`

const More = styled.span`
  padding: 0 ${space[3]};
  border-radius: ${radius.pill};
  background: ${color.accent};
  color: ${color.onAccent};
  font-size: ${typeVar.label.size};
  font-weight: ${typeVar.pill.weight};
`

const ShortSkeleton = styled.span`
  display: none;
  ${media.compact} {
    display: inline-block;
  }
`

const ShortText = styled.span`
  display: none;
  max-width: 14ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  &::before {
    content: attr(data-short);
  }
  ${media.compact} {
    display: inline;
  }
`

/** At phone width a held slot's word stands in for the spinner; the accent fill still marks running work. */
const SpinnerSlot = styled.span`
  display: contents;
  color: ${color.accent};
  ${media.compact} {
    &[data-held='true'] {
      display: none;
    }
  }
`

/** The phone pill keeps only its marks and segments; the panel gives the progress and other jobs. */
const WideOnly = styled.span`
  display: contents;
  ${media.compact} {
    display: none;
  }
`

/** Narrower segments at phone width, so the button fits beside the brand and menu at 360px. */
const Segments = styled.span`
  display: contents;
  ${media.compact} {
    /* A named failure or wait says which step itself, so the segments give way to the brand. */
    &[data-named='true'] {
      display: none;
    }
    [data-state] {
      /* literal-allowed: a phone segment's width, as ProgressSegments' own 14px; no token has this role */
      width: 8px;
    }
  }
`
