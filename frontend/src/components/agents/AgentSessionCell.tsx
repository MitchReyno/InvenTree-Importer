import { useState } from 'react'
import styled from 'styled-components'
import type { AgentSessionDto } from '@invimport/contracts'
import { batchHref, processingStepFor, sessionPageHref } from '#/navigation/batch-route'
import { Button, Link } from '#/components/ui'
import { earlierFromList, needsRecovery } from '#/agents/session-list'
import { color, space, typeVar } from '#/theme/generated/tokens'
import { EarlierAttempts } from './EarlierAttempts'
import { FailureSummary } from './FailureSummary'
import { SessionFailureDetails, type FailureLoader } from './SessionFailureDetails'
import { RawOutputButton } from './RawOutputButton'
import type { RawOutputReader } from './RawOutputDialog'
import type { BatchNames } from './AgentSessions'
import type { SessionLot } from '#/processing/source'
import { SessionLots } from '#/components/processing/session/SessionLots'

/** Attempt states that have ended; a worker may still hold the slot of one. */
export const ENDED = new Set(['ready', 'failed', 'cancelled', 'superseded', 'interrupted'])

type RowProps = {
  session: AgentSessionDto
  title: string
  subject: string
  /** A lot group's lots; absent for a session of one job. */
  lots?: readonly SessionLot[]
  names: BatchNames | undefined
  loadFailure?: FailureLoader
  /** False while a status hint is newer than the read that supplied the status line. */
  statusCurrent?: boolean
  /** False while the row's read is behind, so it can't say that no slot is held. */
  current?: boolean
  /** Why Start fresh can't be offered now. */
  freshReason: string | undefined
  rawOutput?: RawOutputReader
}

/**
 * One session: its title opens the session page, then its latest status or failure, its earlier
 * attempts folded, and recovery when its current attempt failed.
 */
export function AgentSessionCell({
  session,
  title,
  subject,
  lots,
  names,
  loadFailure,
  statusCurrent = true,
  current = true,
  freshReason,
  rawOutput,
}: RowProps) {
  const [details, setDetails] = useState(false)
  const step = processingStepFor(session.stage)
  const href = sessionPageHref(session.batch_id, step, session.job_id, session.attempt_id)
  const failed = needsRecovery(session)
  // A retained failure shows whatever the row offers, a cancelled turn's included.
  const showFailure = failed || session.failure !== undefined
  // TODO(#1296): every listed attempt has a session, so this is always true.
  const hasPage = session.session_state !== null
  const notes = [
    current && session.state === 'waiting_for_user' && 'holds no slot',
    session.occupies_lane &&
      ENDED.has(session.state) &&
      'still holds its slot until the command is confirmed stopped',
  ].filter(Boolean)
  const lotLive = session.subject_id !== null && names?.liveLots?.has(session.subject_id) === true

  return (
    <Cell>
      {hasPage ? (
        <Link href={href} aria-label={`Open session: ${title}`}>
          {title}
        </Link>
      ) : (
        <strong>{title}</strong>
      )}
      {lots && (
        <SessionLots lots={lots} paused={session.paused === true} label={`Lots in ${title}`} />
      )}
      {showFailure && details && (
        <SessionFailureDetails
          key={`${session.attempt_id}:${session.failure?.id ?? 'legacy'}`}
          attemptId={session.attempt_id}
          jobId={session.job_id}
          failure={session.failure}
          load={loadFailure}
        />
      )}
      {showFailure && !details && <FailureSummary failure={session.failure} />}
      {!showFailure && session.latest_status && (
        <Status>
          {session.latest_status.text}
          {!statusCurrent && ' · Updating…'}
        </Status>
      )}
      {notes.length > 0 && <Status>{notes.join(' · ')}</Status>}
      <EarlierAttempts
        count={session.earlier_attempt_count}
        attempts={earlierFromList(session)}
        group={lots !== undefined}
      />
      {failed && hasPage && (
        <Actions role="group" aria-label={`Recover ${title}`}>
          {freshReason ? (
            <Button size="sm" disabledReason={freshReason}>
              Start fresh
            </Button>
          ) : (
            // Start fresh needs the batch's current read, so it runs on the session page.
            <Button as="a" size="sm" href={href}>
              Start fresh
            </Button>
          )}
          <Link href={href}>Open session</Link>
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={details}
            onClick={() => setDetails((open) => !open)}
          >
            Failure details
          </Button>
          {rawOutput && (
            <RawOutputButton attemptId={session.attempt_id} reader={rawOutput} subject={title} />
          )}
          {lotLive && (
            <Link
              href={batchHref(session.batch_id, {
                tab: 'review',
                view: 'lots',
                lotId: session.subject_id!,
              })}
              // The link opens the row's own lot, which a group's title doesn't name.
              aria-label={`Open lot in Review: ${lots?.find((lot) => lot.lotId === session.subject_id)?.label ?? subject}`}
            >
              Open lot in Review
            </Link>
          )}
        </Actions>
      )}
    </Cell>
  )
}

const Cell = styled.div`
  display: grid;
  justify-items: start;
  gap: ${space[2]};
  min-width: 0;
`

const Status = styled.span`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[2]} ${space[4]};
`
