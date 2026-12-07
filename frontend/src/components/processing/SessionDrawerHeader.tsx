import styled from 'styled-components'
import type { SessionHistoryDto } from '@invimport/contracts'
import { EventTime, Link, StatePill } from '#/components/ui'
import { EarlierAttempts } from '#/components/agents/EarlierAttempts'
import { workState } from '#/header/workSegments'
import { modelName } from '#/processing/model-name'
import { attemptsOldestFirst, earlierAttemptsOf } from '#/processing/session-history'
import type { SessionLot } from '#/processing/source'
import { color, space, typeVar } from '#/theme/generated/tokens'
import { SessionLots } from './SessionLots'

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

/** Words for states the shared work states would misname in a session's own header. */
const OWN_WORDS: Partial<Record<string, string>> = {
  cancelled: 'Cancelled',
  cancelling: 'Cancelling',
  superseded: 'Replaced',
}

/** The pill for the attempt shown: its work state, in the session's own words where they differ. */
function attemptPill(attempt: Attempt) {
  const own = attempt.session_state === 'cancelling' ? 'cancelling' : attempt.state
  return { state: workState(own), label: OWN_WORDS[own] }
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
  fullSession,
  lots,
  paused = false,
}: {
  session: Metadata
  fullSession: string
  /** The shown session's lots when it serves a lot group of more than one, or while Match holds one. */
  lots?: readonly SessionLot[]
  paused?: boolean
}) {
  const ordered = attemptsOldestFirst(session.attempts)
  const first = ordered[0]
  const current =
    session.attempts.find((attempt) => attempt.id === session.current_attempt_id) ??
    ordered[ordered.length - 1]
  const end = current.ended?.at
  // Every other attempt is earlier: after a switch to a profile without sessions the shown
  // attempt is the newest retained one. Numbers repeat across a group's anchor lots, IDs don't.
  const earlier = earlierAttemptsOf(session).filter((attempt) => attempt.id !== current.id)

  return (
    <Header aria-label="Session details">
      <Facts>
        <StatePill {...attemptPill(current)} />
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
            <EarlierAttempts count={earlier.length} attempts={earlier} brief />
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
