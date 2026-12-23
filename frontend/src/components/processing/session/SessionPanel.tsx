import styled from 'styled-components'
import {
  SessionFailureDetails,
  FAILED_SESSION_STATES,
} from '#/components/agents/SessionFailureDetails'
import type { ProcessingJobDto } from '@invimport/contracts'
import type { ProcessingClient } from '#/processing/types'
import { RawOutputButton } from '#/components/agents/RawOutputButton'
import { rawOutputReader } from '#/agents/raw-output'
import { drawerItems, sessionSendReason } from '#/processing/session-history'
import {
  newestInboxSeq,
  unreadPendingSends,
  UNPINNED_SESSION,
  usePendingSendKey,
  usePendingSends,
} from '#/processing/pending-sends'
import { useNewestHistory } from '#/processing/useSessionHistory'
import { processingStepFor, sessionPageHref } from '#/navigation/batch-route'
import { Link, ReadState, Small, VisuallyHidden } from '#/components/ui'
import { space } from '#/theme/generated/tokens'
import { startFreshReason } from '#/processing/start-fresh'
import { SessionChatPanel } from './SessionChatPanel'
import { STEP_LABEL } from '#/components/processing/ProcessingParts'
import { SessionSkeleton } from './SessionSkeleton'
import { SessionConversation } from './SessionConversation'

interface Props {
  batchId: string
  job: ProcessingJobDto
  client: Required<Pick<ProcessingClient, 'history' | 'chat'>> &
    Pick<ProcessingClient, 'failure' | 'rawOutput' | 'rawOutputTurn'>
  freshDisabled?: boolean
  /** Why Start fresh would be refused now, from the batch's Processing read. */
  freshReason?: string
  startFresh: () => void
  /** The session the drawer shows, once a fresh read has given it; its history and sends name it. */
  attemptId?: string
  /** Whether the job's live session is still the one shown; a kept drawer's may have moved on. */
  live?: boolean
  /** Why no message, new or retried, can be sent now: a read still landing or an archived batch. */
  sendUnavailable?: string
}

const MOVED_ON =
  'This lot has moved on from this session. Open its newest session to send a message.'
/** Before a verified read pins it, the drawer doesn't know which session it would message. */
const UNPINNED = 'Waiting for this session’s read before sending.'
/** The store a drawer not yet pinned shows: no session's sends. */

/**
 * The drawer's session: the newest page of its history, messages and answers in their place,
 * and the message box. It reads only the newest page; "Open full session" leads to every entry. Live hints invalidate it like every read.
 */
export function SessionPanel({
  batchId,
  job,
  client,
  startFresh,
  freshDisabled,
  freshReason,
  attemptId,
  live = true,
  sendUnavailable,
}: Props) {
  const history = useNewestHistory(client.history, batchId, job.id, attemptId)
  // TODO(#461): the key changes when the session pins, so an unpinned draft disappears.
  const storeKey = usePendingSendKey(batchId, attemptId ?? UNPINNED_SESSION)
  const pending = usePendingSends(storeKey)
  const step = processingStepFor(job.stage)
  const fullSession = sessionPageHref(batchId, step, job.id, attemptId ?? null)
  if (!history.data) {
    return history.isError || history.fetchStatus === 'paused' ? (
      <Small>
        Session history is unavailable. <Link href={fullSession}>Open full session</Link>
      </Small>
    ) : (
      <ReadState phase="empty" skeleton={<SessionSkeleton />}>
        {null}
      </ReadState>
    )
  }
  const { session, entries } = history.data
  const shownPending = unreadPendingSends(pending, history.data)
  const current = session.attempts.find((attempt) => attempt.id === session.current_attempt_id)
  const sessionState = current?.session_state ?? job.session_state ?? 'queued'
  const latest = entries.find((entry) => entry.details.kind === 'status')
  const failed = current && (current.failure || FAILED_SESSION_STATES.has(sessionState))
  const rawOutput = rawOutputReader(client)
  return (
    <>
      {(history.isRefetchError || history.fetchStatus === 'paused') && (
        <Small role="status">Session history could not be refreshed; showing the last copy.</Small>
      )}
      {failed && (
        <SessionFailureDetails
          key={`${current.id}:${current.failure?.id ?? 'legacy'}`}
          attemptId={current.id}
          jobId={job.id}
          failure={current.failure}
          load={client.failure}
        />
      )}
      {current && FAILED_SESSION_STATES.has(sessionState) && rawOutput && (
        <RawOutputButton attemptId={current.id} reader={rawOutput} />
      )}
      <section aria-label="Agent session">
        {latest ? (
          <VisuallyHidden role="status" aria-live="polite">
            Current activity: {latest.summary}
          </VisuallyHidden>
        ) : (
          <Small role="status" aria-live="polite">
            No status yet. The agent’s steps appear here as it works.
          </Small>
        )}
        <History>
          {history.data.before && <Small>Older entries are on the full session page.</Small>}
          {(entries.length > 0 || shownPending.length > 0) && (
            <SessionConversation
              label="Session history"
              items={drawerItems(entries)}
              context={{ batchId, jobId: job.id, step, ...(attemptId ? { attemptId } : {}) }}
              working={sessionState === 'running'}
              pending={shownPending}
            />
          )}
        </History>
      </section>
      <SessionChatPanel
        storeKey={storeKey}
        batchId={batchId}
        jobId={job.id}
        attemptId={attemptId ?? UNPINNED_SESSION}
        label={`Message ${STEP_LABEL[step] ?? 'Processing'}`}
        state={sessionState}
        continuation={current?.continuation}
        newestInboxSeq={newestInboxSeq(history.data, job.id)}
        sendUnavailable={sendUnavailable ?? sendReason(attemptId, live, session)}
        retryUnavailable={sendUnavailable ?? (attemptId ? undefined : UNPINNED)}
        send={(text, key, lotJobId) =>
          client.chat(
            batchId,
            lotJobId,
            { idempotency_key: key, text, attempt_id: attemptId! },
            key,
          )
        }
        refresh={() => void history.refetch()}
        startFresh={startFresh}
        freshReason={freshReason ?? startFreshReason(session.start_fresh)}
        freshDisabled={
          freshDisabled || !live || history.isError || session.current_attempt_id !== job.attempt_id
        }
      />
    </>
  )
}

const History = styled.div`
  display: grid;
  gap: ${space[3]};
`

/** Why the drawer can't message its session now, if it can't. */
function sendReason(
  attemptId: string | undefined,
  live: boolean,
  session: Parameters<typeof sessionSendReason>[0],
) {
  if (!attemptId) {
    return UNPINNED
  }

  return live ? sessionSendReason(session) : MOVED_ON
}
