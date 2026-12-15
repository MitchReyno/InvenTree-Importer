import styled from 'styled-components'

import type { HeaderWorkDto } from '@invimport/contracts'

import { EventTime, media, StatePill, VisuallyHidden } from '#/components/ui'
import {
  stageCountText,
  stageLinkStep,
  stagePillWord,
  stageReason,
  stageSearching,
  stageStatus,
  type BatchCounts,
  type Stage,
  type StageStep,
} from '#/header/workSegments'
import { batchHref } from '#/navigation/batch-route'
import { color, radius, size, space, typeVar } from '#/theme/generated/tokens'

type Session = HeaderWorkDto['active_sessions'][number]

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
}: {
  batch: string
  stage: Stage
  step: StageStep
  counts: BatchCounts | undefined
  sessions: Session[]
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
            </>
          ) : (
            stageReason(stage, step, counts)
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
