import type { ProcessingJobDto, SessionHistoryDto } from '@invimport/contracts'
import type { ProcessingClient } from '#/processing/types'
import { sendRequest } from '#/processing/agent-requests'
import { continuationEnded } from '#/processing/continuation'
import { newestInboxSeq, UNPINNED_SESSION } from '#/processing/pending-sends'
import { SESSION_NOT_READING } from '#/processing/session-history'
import { SessionChatPanel } from './SessionChatPanel'

/** What both session views are given for their message box, from the batch's Processing read. */
export interface ComposerGate {
  /** Why no message can be sent from this page now: a read still landing or an archived batch. */
  sendUnavailable?: string
  /** Whether that read is still current, asked at the press. */
  readyNow: () => boolean
  startFresh: () => void
  freshDisabled?: boolean
  /** Why Start fresh would be refused now. */
  freshReason?: string
  /** Whether other lots share the job's session. */
  grouped?: boolean
  lotLabel?: (lotId: string) => string | undefined
}

interface Props extends ComposerGate {
  storeKey: string
  batchId: string
  jobId: string
  /** The job by a verified Processing read, which alone says where a message goes and if it can. */
  job: ProcessingJobDto | undefined
  /** The session a message goes to, once a verified read has named it. */
  attemptId: string | undefined
  label: string
  chat: NonNullable<ProcessingClient['chat']>
  /** The history on screen, if it has loaded; it only places messages and dates a typed draft. */
  history: SessionHistoryDto | undefined
  refresh: () => void
}

const MOVED_ON =
  'This lot has moved on from this session. Open its newest session to send a message.'
/** Before a verified read names it, the page doesn't know which session it would message. */
const UNPINNED = 'Waiting for this session’s read before sending.'
const TAKES_NONE = 'This session isn’t taking messages now.'

/**
 * The message box of a session, in the drawer and on its page. It doesn't wait for the history: a
 * message can be sent, retried or let go while that loads or can't be read.
 */
export function SessionComposer({
  job,
  jobId,
  attemptId,
  batchId,
  chat,
  history,
  sendUnavailable,
  freshDisabled,
  ...panel
}: Props) {
  const current = job !== undefined && attemptId !== undefined && job.attempt_id === attemptId
  // A session the lot has left is described by its history alone.
  const past = history?.session.attempts.find(
    (attempt) => attempt.id === (attemptId ?? history.session.current_attempt_id),
  )

  return (
    <SessionChatPanel
      {...panel}
      batchId={batchId}
      jobId={jobId}
      attemptId={attemptId ?? UNPINNED_SESSION}
      past={job !== undefined && attemptId !== undefined && !current}
      unverified={job === undefined && attemptId !== undefined}
      shownAttemptId={history?.session.current_attempt_id}
      state={(current ? job.session_state : past?.session_state) ?? 'queued'}
      continuation={current ? job.continuation : past?.continuation}
      newestInboxSeq={history && newestInboxSeq(history, jobId)}
      sendUnavailable={sendUnavailable ?? refusalReason(job, attemptId)}
      freshDisabled={freshDisabled || !current}
      send={(text, key, lotJobId, receiptOnly, to) =>
        sendRequest(chat, batchId, { jobId: lotJobId, attemptId: to, text, key }, receiptOnly)
      }
    />
  )
}

/** Why the server would refuse a message to this session, if it would. */
function refusalReason(job: ProcessingJobDto | undefined, attemptId: string | undefined) {
  if (!attemptId) {
    return UNPINNED
  }
  if (job?.attempt_id !== attemptId) {
    return MOVED_ON
  }
  if (job.chat_eligible) {
    return undefined
  }

  if (job.continuation?.lot) {
    return SESSION_NOT_READING
  }
  // The box says a cancelled or ended session's own reason.
  const closed = job.session_state === 'cancelled' || continuationEnded(job.continuation)

  return closed ? undefined : TAKES_NONE
}
