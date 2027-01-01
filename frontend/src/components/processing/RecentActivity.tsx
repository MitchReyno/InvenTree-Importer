import styled from 'styled-components'
import type { BatchActivityEntryDto } from '@invimport/contracts'
import { Button, EventTime, Small } from '#/components/ui'
import { processingStepFor } from '#/navigation/batch-route'
import { color, radius, space, typeVar } from '#/theme/generated/tokens'
import { ActivitySubject } from './ActivitySubject'
import { Muted, STEP_LABEL } from './ProcessingParts'
import { activityHeadline } from '#/processing/activity-words'

type Props = {
  batchId: string
  /** Newest first; absent while the first read loads or after it failed. */
  entries?: readonly BatchActivityEntryDto[]
  /** The latest read failed or is paused, so any entries shown are the last copy. */
  failed?: boolean
  /** A live change since the shown read: the entries and notes may be behind until it rereads. */
  updating?: boolean
  /** Retries only the activity read, leaving jobs and questions undisturbed. */
  onRetry?: () => void
}

/**
 * Processing's recent activity: each entry leads with the app's recorded event in plain words,
 * linked to what it concerns, with the job's latest status line as a muted note in the agent's own
 * words. Newest first.
 */
export function RecentActivity({
  batchId,
  entries,
  failed = false,
  updating = false,
  onRetry,
}: Props) {
  if (!entries) {
    return failed ? (
      <FailureRow role="status">
        <Muted>Recent activity couldn’t be loaded.</Muted>
        {onRetry && (
          <Button size="sm" variant="ghost" onClick={onRetry}>
            Retry activity
          </Button>
        )}
      </FailureRow>
    ) : (
      <Small role="status">Loading recent activity…</Small>
    )
  }
  // A failed or paused refresh keeps the last copy on screen, and says so.
  const stale = failed && (
    <FailureRow role="status">
      <Small>Recent activity couldn’t be refreshed; showing the last copy.</Small>
      {onRetry && (
        <Button size="sm" variant="ghost" onClick={onRetry}>
          Retry activity
        </Button>
      )}
    </FailureRow>
  )
  // A failure says more than updating, so it wins.
  const refreshing = !failed && updating && <Small role="status">Updating…</Small>
  if (entries.length === 0) {
    return (
      <>
        {stale}
        {refreshing}
        {!stale && !refreshing && <Muted>No agent activity yet.</Muted>}
      </>
    )
  }
  return (
    <>
      {stale}
      {refreshing}
      <List aria-label="Recent activity" aria-busy={!failed && updating}>
        {entries.map((item) => {
          const headline = activityHeadline(
            item,
            STEP_LABEL[processingStepFor(item.stage)] ?? 'Processing',
          )
          return (
            <li key={`${item.job_id}:${item.entry.id}`}>
              <Marker aria-hidden="true" />
              <Body>
                <span>
                  <strong>{headline.lead}</strong>
                  {headline.parts.map((part, index) =>
                    typeof part === 'string' ? (
                      part
                    ) : (
                      // Parts never reorder, so their place is their identity.
                      <ActivitySubject key={index} link={part.link} item={item} batchId={batchId} />
                    ),
                  )}
                </span>
                {item.agent_note && <Note>Agent: {item.agent_note.text}</Note>}
              </Body>
              <EventTime at={item.entry.at} />
            </li>
          )
        })}
      </List>
    </>
  )
}

const List = styled.ol`
  display: flex;
  flex-direction: column;
  gap: ${space[4]};
  margin: 0;
  padding: 0;
  list-style: none;
  li {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: ${space[3]};
    align-items: baseline;
    font-size: ${typeVar.small.size};
  }
  time {
    color: ${color.muted};
    white-space: nowrap;
  }
`

const Marker = styled.span`
  width: 8px;
  height: 8px;
  border-radius: ${radius.round};
  border: 2px solid ${color.muted};
  box-sizing: border-box;
`

const Body = styled.span`
  display: grid;
  gap: ${space[1]};
  min-width: 0;
  overflow-wrap: anywhere;
`

const Note = styled.span`
  color: ${color.muted};
`

const FailureRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
`
