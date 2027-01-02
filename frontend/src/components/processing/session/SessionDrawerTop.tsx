import type { ProcessingJobDto } from '@invimport/contracts'
import { useServerScope } from '#/context'
import { processingStepFor, sessionPageHref } from '#/navigation/batch-route'
import { drawerAttemptOf } from '#/processing/session-history'
import { groupLots, shownLots } from '#/processing/source'
import type { ProcessingClient } from '#/processing/types'
import { shownSession } from '#/processing/shown-session'
import { newestHistoryKey, useNewestHistory } from '#/processing/useSessionHistory'
import { useReadStanding, type Standing } from '#/queries/standing'
import { SessionDrawerHeader } from './SessionDrawerHeader'
import { UnreadSessionState } from './UnreadSessionState'

export type SessionDrawerProps = {
  batchId: string
  job: ProcessingJobDto
  read: NonNullable<ProcessingClient['history']>
  subjectLabel: (id: string | null) => string
  paused?: boolean
  /** The job by a verified Processing read, and how that read stands. */
  currentJob?: ProcessingJobDto
  standing: Standing
  /** The session the drawer shows, as `SessionPanel` reads it. */
  attemptId?: string
}

/**
 * The drawer's header, right under its title and above its questions. It shares the drawer's
 * newest-history query, so it reads nothing more; until that lands it has only Processing's state.
 */
export function SessionDrawerTop({
  batchId,
  job,
  read,
  subjectLabel,
  paused,
  currentJob,
  standing,
  attemptId,
}: SessionDrawerProps) {
  const scope = useServerScope()
  const history = useNewestHistory(read, batchId, job.id, attemptId)
  const historyStanding = useReadStanding(newestHistoryKey(scope, batchId, job.id, attemptId))
  if (!history.data) {
    return <UnreadSessionState job={currentJob} standing={standing} attemptId={attemptId} />
  }
  const { session } = history.data
  return (
    <SessionDrawerHeader
      session={session}
      shown={shownSession(session, historyStanding, { job: currentJob, standing })}
      historyStanding={historyStanding}
      fullSession={sessionPageHref(
        batchId,
        processingStepFor(job.stage),
        job.id,
        attemptId ?? null,
      )}
      lots={shownLots(groupLots(drawerAttemptOf(session, job), subjectLabel))}
      paused={paused}
    />
  )
}
