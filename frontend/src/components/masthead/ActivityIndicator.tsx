import { useId, useMemo } from 'react'
import styled from 'styled-components'
import type { HeaderWorkDto } from '@invimport/contracts'
import { color, radius, space, typeVar } from '#/theme/generated/tokens'
import { observationFresh } from '#/header/observations'
import { useCachedBatchReads } from '#/header/useCachedBatchReads'
import { useServerScope } from '#/context'
import { usePushedLines, withPushedLine } from '#/processing/live-progress'
import { useReadAfterHint, useReadAfterLoss, useReadNewer } from '#/queries/useReadAfterHint'
import { serverQueryKey } from '#/queries/scope'
import { type WorkSummary } from '#/header/workSummary'
import { chipView } from '#/header/chip'
import { openBatchView } from '#/header/openBatch'
import {
  AiMark,
  Skeleton,
  Spinner,
  media,
  ProgressSegments,
  VisuallyHidden,
  visuallyHidden,
  WORK_STATE,
  type WorkState,
} from '#/components/ui'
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
  data: read,
  batchId,
  unavailable,
  now,
  layout = 'bar',
  open,
  onOpenChange,
}: Props) {
  const ids = useId()
  const lines = usePushedLines()
  const data = useMemo(
    () =>
      read && !unavailable
        ? {
            ...read,
            active_sessions: read.active_sessions.map((row) => withPushedLine(row, lines)),
          }
        : read,
    [read, unavailable, lines],
  )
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
  // Who is working, what holds a slot and every count wait for a read after a session change;
  // status-only traffic leaves them current.
  const workCurrent = useReadAfterHint(workKey, 'nonStatus')
  const attentionCurrent = useReadAfterHint(attentionKey, 'nonStatus')
  const attentionAfterHint = useReadAfterHint(attentionKey, 'shown')
  // The open batch's counts come from whichever read is newer, else from attention when the header
  // doesn't count the batch. A newer partial header read couldn't count it, so older counts don't
  // stand in.
  const attentionNewer = useReadNewer(attentionKey, workKey)
  const headerCounts = !!data?.batch_steps.some((entry) => entry.batch_id === batchId)
  const countsFromAttention =
    !!cached.attention && (attentionNewer || (!headerCounts && !data?.work_truncated))
  const current = fresh && workCurrent && (!countsFromAttention || attentionCurrent)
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
    fresh: current,
  })
  const summary = view.summary
  // Everything beside the headline, from the headline's own subject.
  const chip = chipView({ data, batchId, view, fresh: current })
  const { segments, running, progress, more } = chip
  const elsewhere = chip.subject?.batchId === batchId ? undefined : chip.subject?.batchId
  // Outside its batch the pill names the batch it shows, from that batch's cached read.
  // TODO(#1440): one live refresh withholds that name.
  const shown = useCachedBatchReads(elsewhere)
  const pausedTitle = data?.paused_batches.find((entry) => entry.batch_id === elsewhere)?.title
  const idle = summary.idle
  const headline = summary.headline
  const name = summaryName(summary, batchId, elsewhere && (shown.title ?? pausedTitle))
  // Agent work leads a fresh desktop pill with the AI mark. The phone button is the agents status
  // button, so it always carries it.
  const showMark = layout !== 'bar' || chip.agents
  let compact: string | undefined = compactSummaryWord(summary)
  if (!fresh) {
    compact = compactWord(unavailable, !!data)
  } else if (!current) {
    compact = 'Updating'
  }
  const showSegments = segments.length > 0 && layout !== 'condensed'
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
            // At phone width an urgent headline's word takes the spinner's place.
            <SpinnerSlot data-worded={fresh && urgent(summary)}>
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
            (!fresh || !running || urgent(summary)) && (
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
          {(progress || more > 0) && (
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
        current={current}
        statusCurrent={workAfterHint}
        moving={moving}
        countsFromAttention={countsFromAttention}
      />
    </HeaderDisclosure>
  )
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

/** One short word for the phone pill: the summary's state. */
function compactSummaryWord(summary: WorkSummary) {
  if (summary.idle) {
    return 'Idle'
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

/** At phone width an urgent headline's word stands in for the spinner; the accent fill still marks running work. */
const SpinnerSlot = styled.span`
  display: contents;
  color: ${color.accent};
  ${media.compact} {
    &[data-worded='true'] {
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
