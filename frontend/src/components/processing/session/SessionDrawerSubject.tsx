import { drawerAttemptOf } from '#/processing/session-history'
import { groupLots, sessionSubject } from '#/processing/source'
import { useNewestHistory } from '#/processing/useSessionHistory'
import type { SessionDrawerProps } from './SessionDrawerTop'

/**
 * What the drawer's title names after its step: the lot, or how many lots its group serves. It
 * shares the drawer's newest-history query; until that lands it names the job's own lot.
 */
export function SessionDrawerSubject({
  batchId,
  job,
  read,
  subjectLabel,
  attemptId,
}: Omit<SessionDrawerProps, 'paused' | 'currentJob' | 'standing'>) {
  const history = useNewestHistory(read, batchId, job.id, attemptId)
  const own = subjectLabel(job.subject_id)
  const attempt = history.data && drawerAttemptOf(history.data.session, job)

  return sessionSubject(groupLots(attempt, subjectLabel), own)
}
