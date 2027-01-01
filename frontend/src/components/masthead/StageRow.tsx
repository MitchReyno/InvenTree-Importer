import type { HeaderWorkDto } from '@invimport/contracts'
import styled from 'styled-components'
import { color, radius, size, space, typeVar } from '#/theme/generated/tokens'
import { batchHref } from '#/navigation/batch-route'
import {
  stageCountText,
  stageLinkStep,
  stagePillWord,
  stageSearching,
  stageReason,
  stageStatus,
  type BatchCounts,
  type Stage,
  type StageStep,
} from '#/header/workSegments'
import { EventTime, media, StatePill, VisuallyHidden, type WorkState } from '#/components/ui'

type Session = HeaderWorkDto['active_sessions'][number]

/** States whose reason says that nothing is happening. */
const IDLE: ReadonlySet<WorkState> = new Set(['not_started', 'queued', 'paused'])

/**
 * One stage: a link to its step page, or to Match when Match decides its state, with its count, state and a status line, which is its newest
 * listed agent line or else a plain reason.
 */
export function StageRow({
  batch,
  stage,
  step,
  counts,
  sessions,
  current = true,
  statusCurrent = true,
}: {
  batch: string
  stage: Stage
  step: StageStep
  counts: BatchCounts | undefined
  sessions: Session[]
  /** The row's read is current, so it can say that nothing has started. */
  current?: boolean
  /** The status line was read after the last hint about status lines. */
  statusCurrent?: boolean
}) {
  const count = stageCountText(stage, counts)
  const linkStep = stageLinkStep(stage, step)
  // Only a session behind the row's cause gives its line; otherwise the cause's reason shows.
  const status = stageStatus(stage, sessions, step)

  return (
    <li>
      <RowLink
        href={batchHref(batch, {
          tab: 'processing',
          step: linkStep,
        })}
      >
        <RowHead>
          <b>{step.label}</b>
          {count && (
            <RowCount>
              <VisuallyHidden> · </VisuallyHidden>
              {count}
            </RowCount>
          )}
          <VisuallyHidden> · </VisuallyHidden>
          <StatePill
            state={step.state}
            label={stagePillWord(step, counts?.steps[stage], stageSearching(stage, counts))}
          />
        </RowHead>
        <RowStatus>
          {status ? (
            <>
              {status.text} · <EventTime at={status.at} />
              {!statusCurrent && ' · Updating…'}
            </>
          ) : // A space keeps the line's height, so the rows don't jump on each change.
          current || !IDLE.has(step.state) ? (
            stageReason(stage, step, counts)
          ) : (
            '\u00a0'
          )}
        </RowStatus>
      </RowLink>
    </li>
  )
}

const RowLink = styled.a`
  display: flex;
  flex-direction: column;
  gap: ${space[1]};
  padding: ${space[3]} ${space[4]};
  border-radius: ${radius.btn};
  color: ${color.fg};
  text-decoration: none;
  &:hover {
    background: ${color.surface2};
  }
  ${media.compact} {
    min-height: ${size.touch};
  }
`

const RowHead = styled.span`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
  min-width: 0;
  & > :last-child {
    margin-left: auto;
  }
`

const RowCount = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`

const RowStatus = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
  overflow-wrap: anywhere;
`
