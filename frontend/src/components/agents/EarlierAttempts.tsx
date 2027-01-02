import styled from 'styled-components'
import { EventTime, Link, Small, StandingNote, WORK_STATE } from '#/components/ui'
import { workState } from '#/header/workSegments'
import {
  earlierAttemptsLabel,
  failureHeadline,
  NEEDS_RECOVERY,
  type EarlierAttempt,
} from '#/agents/session-list'
import type { Standing } from '#/queries/standing'
import { color, space, typeVar } from '#/theme/generated/tokens'

type Props = {
  /** How many earlier attempts the session has, which may be more than `attempts` holds. */
  count: number
  /** Newest first; absent until read. */
  attempts?: readonly EarlierAttempt[]
  /** How the read behind `attempts` stands, when the page around it doesn't say. */
  standing?: Standing
  /** Why the attempts aren't shown yet. */
  status?: 'loading' | 'failed'
  /** Called when the list first opens, so a reader can load it then. */
  onOpen?: () => void
  /** Called when the fold opens or closes, so a reader can pause polling while collapsed. */
  onToggle?: (open: boolean) => void
  /** "2 earlier failed", after a line that already names the current attempt. */
  brief?: boolean
  /** The session serves a lot group, whose earlier attempts are on its lots' session pages. */
  group?: boolean
}

/** Whether an attempt failed rather than ending some other way, such as a cancel. */
function failed(attempt: EarlierAttempt) {
  return Boolean(attempt.failure) || NEEDS_RECOVERY.has(attempt.sessionState ?? attempt.state)
}

/** The session states a replaced attempt can hold without having finished. */
const REPLACED_AS = new Set([
  'queued',
  'waiting_for_capacity',
  'waiting_input',
  'superseded',
  'cancelled',
])

function attemptText(attempt: EarlierAttempt) {
  if (failed(attempt)) {
    return failureHeadline(attempt.failure)
  }
  const own = attempt.sessionState ?? attempt.state
  // Replaced before it finished, so its own state says nothing about how it ended; the server
  // settles a replaced attempt's session as cancelled.
  if (attempt.state === 'superseded' && REPLACED_AS.has(own)) {
    return 'Replaced by a later attempt'
  }
  // The shared word for its state is what the stage reads now: Not started.
  if (attempt.state === 'cancelled' || own === 'cancelled') {
    return 'Cancelled'
  }
  return WORK_STATE[workState(own)].word
}

function olderText(older: number, group: boolean) {
  const noun = older === 1 ? 'attempt is' : 'attempts are'
  return `${older} older ${noun} on ${group ? 'the session pages of its lots' : 'the session page'}.`
}

/** "2 earlier attempts failed ▸", folding each earlier attempt's time and cause under a session. */
export function EarlierAttempts({
  count,
  attempts,
  status,
  standing = 'current',
  onOpen,
  onToggle,
  brief = false,
  group = false,
}: Props) {
  if (count === 0) {
    return null
  }
  const complete = attempts !== undefined && attempts.length === count
  const allFailed = complete && attempts.every(failed)
  let label: string
  if (brief) {
    label = complete ? `${count} earlier ${allFailed ? 'failed' : 'ended'}` : `${count} earlier`
  } else {
    label = complete
      ? earlierAttemptsLabel(count, allFailed)
      : `${count} earlier attempt${count === 1 ? '' : 's'}`
  }

  return (
    <Fold
      onToggle={(event) => {
        const isOpen = event.currentTarget.open
        onToggle?.(isOpen)
        if (isOpen) {
          onOpen?.()
        }
      }}
    >
      <summary>{label}</summary>
      {status === 'loading' && <Small role="status">Loading earlier attempts…</Small>}
      {status === 'failed' && <Small role="alert">Earlier attempts couldn’t be loaded.</Small>}
      {attempts && attempts.length > 0 && <StandingNote standing={standing} />}
      {attempts && attempts.length > 0 && (
        <Attempts aria-label="Earlier attempts">
          {attempts.map((attempt) => (
            <li key={attempt.id}>
              {attempt.pageHref ? (
                <Link href={attempt.pageHref}>Attempt {attempt.number}</Link>
              ) : (
                <span>Attempt {attempt.number}</span>
              )}
              <EventTime at={attempt.at} />
              <span>
                {attemptText(attempt)}
                {attempt.occupiesSlot && ' · still holds its slot'}
              </span>
            </li>
          ))}
        </Attempts>
      )}
      {attempts && attempts.length < count && (
        <Small>{olderText(count - attempts.length, group)}</Small>
      )}
    </Fold>
  )
}

const Fold = styled.details`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
  summary {
    cursor: pointer;
    width: fit-content;
  }
`

const Attempts = styled.ol`
  display: grid;
  gap: ${space[2]};
  margin: ${space[2]} 0 0;
  padding: 0;
  list-style: none;
  li {
    display: flex;
    flex-wrap: wrap;
    gap: ${space[1]} ${space[3]};
  }
`
