import { useId, type ReactNode } from 'react'
import styled from 'styled-components'
import type { SessionHistoryDto } from '@invimport/contracts'
import { Button, DebugDetails, EventTime, media } from '#/components/ui'

import { FAILED_SESSION_STATES } from '#/agents/failed-session'
import { RawOutputButton } from '#/components/agents/RawOutputButton'
import type { RawOutputReader } from '#/components/agents/RawOutputDialog'
import { modelName } from '#/processing/model-name'
import { attemptsOldestFirst } from '#/processing/session-history'
import type { ShownSession } from '#/processing/shown-session'
import type { Standing } from '#/queries/standing'
import { SessionState } from './SessionState'
import { color, size, space, type, typeVar } from '#/theme/generated/tokens'

type Metadata = SessionHistoryDto['session']
type Attempt = Metadata['attempts'][number]

const PROVIDER = { claude: 'Claude', codex: 'Codex' }
const RUNS_ON = { agent_vm: 'in the agent VM', host: 'on this computer', fixture: 'as a fixture' }

function webWords(attempt: Attempt) {
  if (attempt.web === null) {
    return 'no web access'
  }
  return attempt.web.public_pages ? 'web pages allowed' : 'web pages off'
}

function modelWords(attempt: Attempt) {
  if (!attempt.selection) {
    return 'Deterministic fixture'
  }
  const id = attempt.actual_model ?? attempt.selection.model
  const name = modelName(id)
  return name === id ? `${PROVIDER[attempt.selection.provider]} ${id}` : name
}

/**
 * The session page's header: step and subject, state, model and span from when it was first queued,
 * with where it runs, its web setting and its attempts on request.
 */
export function SessionPageHeader({
  title,
  session,
  shown,
  standing,
  lotHref,
  back,
  rawOutput,
}: {
  title: string
  session: Metadata
  shown: ShownSession
  /** How everything the header says of the session's state stands. */
  standing: Standing
  lotHref?: string
  /** The way back to the step that lists this session. */
  back?: ReactNode
  rawOutput?: RawOutputReader
}) {
  const headingId = useId()
  const ordered = attemptsOldestFirst(session.attempts)
  const first = ordered[0]
  const current = shown.attempt
  const count = session.attempts.length
  // By the attempt's state alone: a retained diagnostic can sit on a running turn (a pending reap).
  const failed = FAILED_SESSION_STATES.has(current.session_state ?? '')
  return (
    <Header aria-labelledby={headingId}>
      <TitleRow>
        <h2 id={headingId}>{title}</h2>
        <SessionState facts={current} standing={standing} />
        <Actions>
          {lotHref && (
            <Button as="a" size="sm" href={lotHref}>
              Open lot in Review
            </Button>
          )}
          {back}
        </Actions>
      </TitleRow>
      <Facts>
        <span>
          {modelWords(current)} · queued <EventTime at={first.queued_at} />
          {current.ended && (
            <>
              {current.ended.source === 'transition' ? ' to ' : ' · last activity '}
              <EventTime at={current.ended.at} />
            </>
          )}
        </span>
        <details>
          <summary>Details</summary>
          <p>
            Runs {RUNS_ON[current.runs_on]} · {webWords(current)} · {count}{' '}
            {count === 1 ? 'attempt' : 'attempts'}
          </p>
        </details>
      </Facts>
      {failed && rawOutput && (
        <div>
          <RawOutputButton attemptId={current.id} reader={rawOutput} />
        </div>
      )}
      <DebugDetails
        label="Session"
        rows={[
          { label: 'Job', value: session.job_id },
          { label: 'Current attempt', value: session.current_attempt_id },
          { label: 'Profile', value: current.profile_id },
          { label: 'Inbox read to', value: session.inbox_acked_seq },
        ]}
      >
        {/* A failed session has its button above. This one and its dialog close with the block. */}
        {!failed && rawOutput && (
          <div>
            <RawOutputButton attemptId={current.id} reader={rawOutput} />
          </div>
        )}
      </DebugDetails>
    </Header>
  )
}

const Header = styled.section`
  display: grid;
  gap: ${space[3]};
  min-width: 0;
`

const TitleRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
  h2 {
    ${type.h1}
    margin: 0;
  }
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
  margin-left: auto;
`

const Facts = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[1]} ${space[4]};
  p {
    margin: ${space[1]} 0 0;
  }
  summary {
    cursor: pointer;
    ${media.compact} {
      min-height: ${size.touch};
      line-height: ${size.touch};
    }
  }
  font-size: ${typeVar.small.size};
  color: ${color.muted};
  overflow-wrap: anywhere;
`
