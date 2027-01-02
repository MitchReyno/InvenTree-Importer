import styled from 'styled-components'
import type { SessionHistoryDto } from '@invimport/contracts'
import { EventTime, Link } from '#/components/ui'
import { EarlierAttempts } from '#/components/agents/EarlierAttempts'
import { modelName } from '#/processing/model-name'
import { attemptsOldestFirst, earlierAttemptsOf } from '#/processing/session-history'
import type { ShownSession } from '#/processing/shown-session'
import type { SessionLot } from '#/processing/source'
import { worstStanding, type Standing } from '#/queries/standing'
import { color, space, typeVar } from '#/theme/generated/tokens'
import { SessionLots } from './SessionLots'
import { SessionState } from './SessionState'

type Metadata = SessionHistoryDto['session']
type Attempt = Metadata['attempts'][number]

const RUNS_ON = { agent_vm: 'agent VM', host: 'this computer', fixture: 'fixture' }

function webWords(attempt: Attempt) {
  if (attempt.web === null) {
    return 'no web'
  }
  return attempt.web.public_pages ? 'web on' : 'web off'
}

function modelWords(attempt: Attempt) {
  if (!attempt.selection) {
    return 'Deterministic fixture'
  }
  return modelName(attempt.actual_model ?? attempt.selection.model)
}

function sameDay(a: string, b: string) {
  return new Date(a).toDateString() === new Date(b).toDateString()
}

/**
 * The drawer's header, from the session's history metadata, so a drawer opened from Processing
 * has it for any session: its state, model, where it ran, web, span and earlier attempts.
 */
export function SessionDrawerHeader({
  session,
  shown,
  historyStanding,
  fullSession,
  lots,
  paused = false,
}: {
  session: Metadata
  shown: ShownSession
  /** How the history stands, which the lots and the earlier attempts come from. */
  historyStanding: Standing
  fullSession: string
  /** The shown session's lots when it serves a lot group of more than one, or while Match holds one. */
  lots?: readonly SessionLot[]
  paused?: boolean
}) {
  const ordered = attemptsOldestFirst(session.attempts)
  const first = ordered[0]
  const current = shown.attempt
  const end = current.ended?.at
  // Numbers repeat across a group's anchor lots, IDs don't.
  const earlier = earlierAttemptsOf(session, current.id)

  return (
    <Header aria-label="Session details">
      <Facts>
        <SessionState
          facts={current}
          standing={lots ? worstStanding([shown.standing, historyStanding]) : shown.standing}
        />
        <span>
          {modelWords(current)} · {RUNS_ON[current.runs_on]} · {webWords(current)} ·{' '}
          <EventTime at={first.queued_at} />
          {end && (
            <>
              –<EventTime at={end} clockToday={sameDay(first.queued_at, end)} />
            </>
          )}
        </span>
      </Facts>
      <Attempts>
        {earlier.length > 0 && (
          <>
            <span>Attempt {current.number} ·</span>
            <EarlierAttempts
              count={earlier.length}
              attempts={earlier}
              standing={historyStanding}
              brief
            />
          </>
        )}
        <Link href={fullSession}>Open full session</Link>
      </Attempts>
      {lots && <SessionLots lots={lots} paused={paused} label="Lots in this session" />}
    </Header>
  )
}

const Header = styled.section`
  display: grid;
  gap: ${space[2]};
  min-width: 0;
`

const Facts = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
  font-size: ${typeVar.small.size};
  color: ${color.muted};
  overflow-wrap: anywhere;
`

const Attempts = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: ${space[2]} ${space[3]};
  font-size: ${typeVar.small.size};
  > a {
    margin-left: auto;
  }
`
