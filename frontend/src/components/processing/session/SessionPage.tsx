import { useEffect, useState, type ReactNode } from 'react'
import styled from 'styled-components'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { MediaEvidenceDto, ProcessingJobDto, SessionHistoryDto } from '@invimport/contracts'
import type { FailureLoader } from '#/components/agents/SessionFailureDetails'
import type { RawOutputReader } from '#/components/agents/RawOutputDialog'
import {
  Banner,
  Button,
  FilterChips,
  LastChecked,
  Link,
  Small,
  StandingNote,
  media,
} from '#/components/ui'
import { batchHref, type ProcessingStep } from '#/navigation/batch-route'
import { conversation, filterCount, type ConversationFilter } from '#/processing/session-history'
import { useSessionPageHistory } from '#/processing/useSessionHistory'
import { useQuestionsWithDrafts } from '#/processing/useQuestionsWithDrafts'
import type { ProcessingClient } from '#/processing/types'
import { shownSession, unreadSession } from '#/processing/shown-session'
import { waitingQuestion } from '#/processing/waiting-question'
import { worstStanding, type Standing } from '#/queries/standing'
import { color, radius, space } from '#/theme/generated/tokens'
import { groupLots, sessionSubject, shownLots } from '#/processing/source'
import { SessionComposer, type ComposerGate } from './SessionComposer'
import { continuationEnded } from '#/processing/continuation'
import {
  unreadPendingSends,
  UNPINNED_SESSION,
  usePendingSendKey,
  usePendingSends,
} from '#/processing/pending-sends'
import type { ConversationRowProps } from './ConversationRow'
import { SessionConversation } from './SessionConversation'
import { SessionPageHeader } from './SessionPageHeader'
import { SessionLots } from './SessionLots'
import { SessionPagePanels } from './SessionPagePanels'
import { SessionWaiting } from './SessionWaiting'
import { SessionSkeleton } from './SessionSkeleton'
import { UnreadSessionState } from './UnreadSessionState'
import { STEP_LABEL } from '#/components/processing/ProcessingParts'

const FILTERS: { id: ConversationFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'messages', label: 'Messages' },
  { id: 'inputs', label: 'Your inputs' },
  { id: 'photos', label: 'Photos' },
  { id: 'web', label: 'Web' },
]

type Props = {
  batchId: string
  jobId: string
  /** One session of the job's to show, as a drawer's link names it; every session when absent. */
  attemptId?: string
  step: ProcessingStep
  client: Required<Pick<ProcessingClient, 'history' | 'chat'>> & Pick<ProcessingClient, 'brief'>
  loadFailure?: FailureLoader
  /** The raw output reads, for the header's and each failed attempt's Raw output button. */
  rawOutput?: RawOutputReader
  /** The job as the batch's Processing read has it; absent until read or once it has left. */
  job: ProcessingJobDto | undefined
  subjectLabel: (id: string | null) => string
  /** The batch's files, which picture the photos the session used. */
  evidence?: readonly MediaEvidenceDto[]
  /** Whether the subject is a live lot, so the header can link it in Review. */
  isLot: (id: string | null) => boolean
  /** The batch's agents are paused, so a lot's queued work reads Paused. */
  paused?: boolean
  answerForm: NonNullable<ConversationRowProps['answerForm']>
  /** The answered questions its sessions asked, from every lot, folded below the open ones. */
  answered?: (attemptIds: ReadonlySet<string>) => ReactNode
  /** The questions a session's lots still wait on, leaving out those this tab answered. */
  openQuestions: (attemptId: string) => string[]
  /** A question's answer form on this page holds an unsaved draft. */
  isAnswerDirty: (questionId: string) => boolean
  composer: ComposerGate
  /** Whether the batch's Processing read is this page's own, so `job` names its real session. */
  verified: boolean
  /** How that Processing read stands. */
  standing: Standing
}

const isNotFound = (error: unknown) =>
  error instanceof IntakeRequestError &&
  (error.code === 'session_not_found' || error.status === 404)

/**
 * A session's page inside its batch's Processing: its whole history as one conversation, oldest
 * first, with filters, Load older, the message box, and panels of what it viewed and cited.
 */
export function SessionPage(props: Props) {
  const { batchId, jobId, step, client } = props
  const {
    query,
    history,
    olderRead,
    loadOlder,
    older,
    refreshFailed,
    standing: historyStanding,
  } = useSessionPageHistory(client.history, batchId, jobId, props.attemptId)
  const [filter, setFilter] = useState<ConversationFilter>('all')
  // An entry to bring into view once the filter that showed it has been cleared.
  const [reveal, setReveal] = useState<string | null>(null)
  // Moves focus in the DOM to the revealed entry after it renders.
  useEffect(() => {
    if (reveal === null) {
      return
    }
    const target =
      document.getElementById(reveal) ??
      document.querySelector<HTMLElement>(`[data-entry="${CSS.escape(reveal)}"]`)
    openEnclosing(target)
    const focusable = target?.querySelector<HTMLElement>(':scope > summary') ?? target
    focusable?.scrollIntoView?.({ block: 'center' })
    focusable?.focus()
    setReveal(null)
  }, [reveal])
  // A page of one session shows that session alone: its header, dividers and answers.
  const held = history && props.attemptId ? onlySession(history, props.attemptId) : history
  const questions = useQuestionsWithDrafts(held, props.isAnswerDirty)
  // The session a message goes to: the one this page names, or the job's own by Processing.
  const sendAttempt =
    props.attemptId ?? (props.verified ? props.job?.attempt_id : undefined) ?? undefined
  const storeKey = usePendingSendKey(batchId, sendAttempt ?? UNPINNED_SESSION)
  // The transcript shows what was sent to the session it shows, which can lag behind Processing.
  const transcriptKey = usePendingSendKey(
    batchId,
    props.attemptId ?? held?.session.current_attempt_id ?? sendAttempt ?? UNPINNED_SESSION,
  )
  const pending = usePendingSends(transcriptKey)
  // A definite "not found" wins over history read earlier, which may belong to another scope.
  if (isNotFound(query.error)) {
    return (
      <div role="status">
        <Banner tone="warn">This session was not found.</Banner>
      </div>
    )
  }
  const stepLabel = STEP_LABEL[step] ?? 'Processing'

  const composer = (
    <SessionComposer
      {...props.composer}
      // A link to another session starts its box afresh; a read naming a newer one doesn't.
      key={props.attemptId ?? jobId}
      storeKey={storeKey}
      batchId={batchId}
      jobId={jobId}
      job={props.verified ? props.job : undefined}
      attemptId={sendAttempt}
      label={`Message ${stepLabel}`}
      chat={client.chat}
      history={held}
      onScreen={props.attemptId ? undefined : held?.session.current_attempt_id}
      refresh={() => void query.refetch()}
    />
  )
  const back = (
    <Link href={batchHref(batchId, { tab: 'processing', step })}>Back to {stepLabel}</Link>
  )

  const verifiedJob = props.verified ? props.job : undefined
  const shownState =
    held &&
    shownSession(held.session, historyStanding, { job: verifiedJob, standing: props.standing })
  // While the history is first read its question may be about to show, so the line waits for it.
  const waits =
    shownState?.attempt ??
    (historyStanding === 'unavailable' ? unreadSession(verifiedJob, props.attemptId) : undefined)
  const asking = shownState?.attempt.id ?? verifiedJob?.attempt_id
  const waitsOn =
    waits &&
    waitingQuestion(
      waits,
      questions.entries,
      filter,
      props.verified && asking ? props.openQuestions(asking) : undefined,
    )

  const showEntry = (entryId: string) => {
    setFilter('all')
    setReveal(entryId)
  }

  // One frame for every state of the history, so the message box stays mounted as it loads.
  const frame = (parts: { header?: ReactNode; main: ReactNode; side?: ReactNode }) => (
    <Page>
      <Card>
        <Section>{parts.header}</Section>
      </Card>
      <Columns>
        <Card>
          {parts.main}
          {waitsOn && (
            <SessionWaiting
              lastKnown={(shownState?.standing ?? props.standing) === 'unavailable'}
              {...(waitsOn.kind === 'hidden'
                ? { show: () => showEntry(waitsOn.entryId) }
                : {
                    href: batchHref(batchId, {
                      tab: 'processing',
                      step,
                      ...(waitsOn.questionId ? { questionId: waitsOn.questionId } : {}),
                    }),
                    text: waitsOn.questionId
                      ? 'Open its question'
                      : `See questions in ${stepLabel}`,
                  })}
            />
          )}
          <Section>{composer}</Section>
        </Card>
        {parts.side}
      </Columns>
    </Page>
  )

  if (!held || !shownState) {
    const unavailable = historyStanding === 'unavailable'

    return frame({
      header: (
        <>
          <UnreadSessionState
            job={props.verified ? props.job : undefined}
            standing={props.standing}
            attemptId={props.attemptId}
          />
          {back}
        </>
      ),
      main: (
        <Section>
          {unavailable ? (
            <div role="alert">
              <Banner tone="bad">Session history is unavailable.</Banner>
            </div>
          ) : (
            <SessionSkeleton />
          )}
        </Section>
      ),
    })
  }
  const { session, entries } = held
  const state = shownState
  const context = {
    batchId,
    jobId,
    step,
    ...(props.attemptId ? { attemptId: props.attemptId } : {}),
    showEntry,
    daysShown: true as const,
    outputEntry: (proposalId: string) =>
      entries.find(
        ({ details }) => details.kind === 'proposal' && details.proposal_id === proposalId,
      )?.id,
  }
  const current = session.attempts.find((attempt) => attempt.id === session.current_attempt_id)
  const lots = groupLots(current, props.subjectLabel)
  const title = `${stepLabel} · ${sessionSubject(lots, props.subjectLabel(session.subject_id))}`
  const shown = shownLots(lots)
  const shownPending = unreadPendingSends(pending, held)
  const { startFresh, freshDisabled } = props.composer
  // One its lot moved on from, pinned or not, is history.
  const ended = continuationEnded(current?.continuation)
  const items = conversation({ ...held, entries: questions.entries })
  // A filter with nothing in it is left out, unless it is the one chosen.
  const filters = FILTERS.map((option) => ({
    ...option,
    count: filterCount(entries, option.id),
  })).filter(({ id, count }) => id === 'all' || id === filter || count > 0)
  const showOlderRead = olderRead && (olderRead.polled || olderRead.standing !== 'current')
  const hasControls = filters.length > 1 || held.below || older !== 'idle' || showOlderRead

  return frame({
    header: (
      <>
        <SessionPageHeader
          title={title}
          session={session}
          shown={state}
          // The lots below come from the history.
          standing={shown ? worstStanding([state.standing, historyStanding]) : state.standing}
          rawOutput={props.rawOutput}
          back={back}
          lotHref={
            props.isLot(session.subject_id)
              ? batchHref(batchId, { tab: 'review', view: 'lots', lotId: session.subject_id! })
              : undefined
          }
        />
        {shown && (
          <SessionLots lots={shown} paused={props.paused === true} label={`Lots in ${title}`} />
        )}
        {refreshFailed && (
          <Small role="status">
            Session history could not be refreshed; showing the last copy.
          </Small>
        )}
      </>
    ),
    main: (
      <>
        {hasControls && (
          <Controls>
            {filters.length > 1 && (
              <FilterChips
                label="Show"
                value={filter}
                onChange={(id) => setFilter(id as ConversationFilter)}
                options={filters}
              />
            )}
            {held.below && (
              <Button size="sm" disabled={older === 'loading'} onClick={() => void loadOlder()}>
                {held.before ? 'Load older' : 'Check older history'}
              </Button>
            )}
            {older === 'failed' && <Small role="alert">Older entries couldn’t be loaded.</Small>}
            {older === 'none' && <Small role="status">Nothing older was found.</Small>}
            {showOlderRead && <OlderStanding {...olderRead} />}
          </Controls>
        )}
        {items.length + shownPending.length > 0 && (
          <Section>
            <SessionConversation
              label="Session conversation"
              items={items}
              working={state.running && state.standing === 'current'}
              pending={shownPending}
              filter={filter}
              context={context}
              answerForm={props.answerForm}
              loadFailure={props.loadFailure}
              rawOutput={props.rawOutput}
              loadBrief={client.brief}
              lotLabel={props.subjectLabel}
              startFresh={
                ended || !props.job?.attempt_id
                  ? undefined
                  : {
                      // Processing names the session to replace; its divider offers it.
                      attemptId: props.job.attempt_id,
                      run: startFresh,
                      disabled: freshDisabled === true,
                      reason: props.composer.freshReason,
                    }
              }
            />
          </Section>
        )}
        {items.length + shownPending.length === 0 && (
          // The header says how the session stands, so this claims nothing about it.
          <Section>
            <Small>Nothing from this session to show.</Small>
          </Section>
        )}
        {props.answered?.(new Set(session.attempts.map((attempt) => attempt.id)))}
      </>
    ),
    side: (
      <SessionPagePanels
        entries={entries}
        evidence={props.evidence}
        older={held.before ? 'remain' : held.below ? 'possible' : undefined}
        context={context}
      />
    ),
  })
}

/** Says that entries below the newest page are from an earlier read, with a way to read them now. */
function OlderStanding({
  at,
  standing,
  checkNow,
}: {
  at: number
  standing: Standing
  checkNow: () => void
}) {
  return (
    <>
      <Small>
        Older entries:{' '}
        {at > 0 ? (
          <LastChecked at={at} standing={standing} />
        ) : (
          <StandingNote standing={standing} />
        )}
      </Small>
      {standing === 'unavailable' && (
        <Button size="sm" onClick={checkNow}>
          Check again
        </Button>
      )}
    </>
  )
}

const Page = styled.div`
  display: grid;
  gap: ${space[6]};
  min-width: 0;
`

const Columns = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  /* The side panels take a column only when they have something to show. */
  &:has(> aside) {
    grid-template-columns: minmax(0, 1fr) minmax(0, 18rem);
  }
  gap: ${space[6]};
  align-items: start;
  ${media.compact} {
    &,
    &:has(> aside) {
      grid-template-columns: minmax(0, 1fr);
    }
  }
`

const Card = styled.div`
  min-width: 0;
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
  /* Sections keep the card's corners without clipping a focus ring or an open picker. */
  > :first-child {
    border-top: 0;
  }
`

const Section = styled.div`
  display: grid;
  gap: ${space[4]};
  min-width: 0;
  padding: ${space[5]} ${space[6]};
  border-top: 1px solid ${color.line};
`

const Controls = styled.div`
  padding: ${space[4]} ${space[6]};
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
`

/** Opens the groups an entry sits in, since a closed one can't be scrolled to or focused. */
function openEnclosing(target: HTMLElement | null) {
  let group = target?.parentElement?.closest('details')
  while (group) {
    group.open = true
    group = group.parentElement?.closest('details')
  }
}

/** The read as one session's: its attempt headers narrowed to that session's. */
function onlySession<T extends { session: SessionHistoryDto['session'] }>(
  read: T,
  attemptId: string,
): T {
  return {
    ...read,
    session: {
      ...read.session,
      attempts: read.session.attempts.filter((attempt) => attempt.id === attemptId),
    },
  }
}
