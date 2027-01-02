import styled from 'styled-components'
import { SessionFailureDetails } from '#/components/agents/SessionFailureDetails'
import { attemptFailed, FAILED_SESSION_STATES } from '#/agents/failed-session'
import type { ProcessingJobDto } from '@invimport/contracts'
import type { ProcessingClient } from '#/processing/types'
import { RawOutputButton } from '#/components/agents/RawOutputButton'
import { rawOutputReader } from '#/agents/raw-output'
import { drawerItems } from '#/processing/session-history'
import {
  unreadPendingSends,
  UNPINNED_SESSION,
  usePendingSendKey,
  usePendingSends,
} from '#/processing/pending-sends'
import { shownSession } from '#/processing/shown-session'
import { newestHistoryKey, useNewestHistory } from '#/processing/useSessionHistory'
import { useReadStanding, worstStanding, type Standing } from '#/queries/standing'
import { useReadAfterHint } from '#/queries/useReadAfterHint'
import { useServerScope } from '#/context'
import { processingStepFor, sessionPageHref } from '#/navigation/batch-route'
import { Link, ReadState, Small, VisuallyHidden } from '#/components/ui'
import { space } from '#/theme/generated/tokens'
import { SessionComposer, type ComposerGate } from './SessionComposer'
import { STEP_LABEL } from '#/components/processing/ProcessingParts'
import { SessionSkeleton } from './SessionSkeleton'
import { SessionConversation } from './SessionConversation'

interface Props {
  batchId: string
  job: ProcessingJobDto
  client: Required<Pick<ProcessingClient, 'history' | 'chat'>> &
    Pick<ProcessingClient, 'failure' | 'rawOutput' | 'rawOutputTurn'>
  composer: ComposerGate
  /** The job by a verified Processing read, which a kept drawer's `job` may no longer be. */
  currentJob?: ProcessingJobDto
  /** How that Processing read stands. */
  standing: Standing
  /** The session the drawer shows, once a fresh read has given it; its history and sends name it. */
  attemptId?: string
}

/**
 * The drawer's session: the newest page of its history, messages and answers in their place,
 * and the message box. It reads only the newest page; "Open full session" leads to every entry. Live hints invalidate it like every read.
 */
export function SessionPanel(props: Props) {
  const { batchId, job, client, composer, currentJob, attemptId } = props
  const historyKey = newestHistoryKey(useServerScope(), batchId, job.id, attemptId)
  const historyStanding = useReadStanding(historyKey)
  const linesCurrent = useReadAfterHint(historyKey, 'shown')
  const history = useNewestHistory(client.history, batchId, job.id, attemptId)
  const storeKey = usePendingSendKey(batchId, attemptId ?? UNPINNED_SESSION)
  const pending = usePendingSends(storeKey)
  const step = processingStepFor(job.stage)
  const fullSession = sessionPageHref(batchId, step, job.id, attemptId ?? null)

  const transcript = () => {
    if (!history.data) {
      return historyStanding === 'unavailable' ? (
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
    const shown = shownSession(session, historyStanding, {
      job: currentJob,
      standing: props.standing,
    })
    const standing = worstStanding([shown.standing, historyStanding])
    const statuses = entries.filter((entry) => entry.details.kind === 'status')
    // An earlier attempt's last line isn't what this one is doing.
    const latest = statuses.find(
      (entry) => entry.who === 'agent' && entry.attempt === shown.attempt.number,
    )
    const noStatus = statuses.length === 0 && history.data.before === undefined
    const failed =
      current && attemptFailed({ failure: current.failure, session_state: sessionState })
    const rawOutput = rawOutputReader(client)
    return (
      <>
        {historyStanding === 'unavailable' && (
          <Small role="status">
            Session history could not be refreshed; showing the last copy.
          </Small>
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
          {latest && shown.running && standing !== 'unavailable' && (
            // Busy rather than removed while a read is due, so an unchanged line isn't read again.
            <VisuallyHidden
              role="status"
              aria-live="polite"
              aria-busy={!linesCurrent || standing === 'updating'}
            >
              Current activity: {latest.summary}
            </VisuallyHidden>
          )}
          {noStatus && linesCurrent && (
            <Small role="status" aria-live="polite">
              No status yet. The agent’s steps appear here as it works.
            </Small>
          )}
          <History>
            {history.data.before && <Small>Older entries are on the full session page.</Small>}
            {!history.data.before && history.data.page_full && (
              <Small>
                <Link href={fullSession}>Check older history</Link> on the full session page.
              </Small>
            )}
            {(entries.length > 0 || shownPending.length > 0) && (
              <SessionConversation
                label="Session history"
                items={drawerItems(entries)}
                context={{ batchId, jobId: job.id, step, ...(attemptId ? { attemptId } : {}) }}
                working={shown.running && shown.standing === 'current'}
                pending={shownPending}
              />
            )}
          </History>
        </section>
      </>
    )
  }

  return (
    <>
      {transcript()}
      <SessionComposer
        {...composer}
        storeKey={storeKey}
        batchId={batchId}
        jobId={job.id}
        job={currentJob}
        attemptId={attemptId}
        label={`Message ${STEP_LABEL[step] ?? 'Processing'}`}
        chat={client.chat}
        history={history.data}
        onScreen={attemptId ? undefined : history.data?.session.current_attempt_id}
        refresh={() => void history.refetch()}
      />
    </>
  )
}

const History = styled.div`
  display: grid;
  gap: ${space[3]};
`
