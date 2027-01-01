import type { ReactNode } from 'react'
import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import { questionView, type CaptureSnapshotDto, type ProcessingJobDto } from '@invimport/contracts'
import { continuationNeedsSaying, continuationNote } from '#/processing/continuation'
import { assumptionLine, questionKindLabel, stepKinds } from '#/processing/question-summary'
import {
  Heading,
  HelpButton,
  Paragraph,
  Panel,
  Small,
  Button,
  Pill,
  StatePill,
} from '#/components/ui'
import { workPill } from '#/header/workSegments'
import { ProcessingSources } from './ProcessingSources'
import { STALE_REASON } from '#/processing/examine-fields'

type Job = ProcessingJobDto

/** Why a job in this state is not moving, beside its state pill. */
const STATE_REASON: Partial<Record<Job['state'], string>> = {
  waiting_for_login: 'The provider needs signing in.',
  waiting_for_capacity: 'Waiting for subscription capacity.',
  interrupted: 'Interrupted. Start a new attempt to continue.',
  cancelled: 'Cancelled.',
  superseded: 'Its inputs changed since it ran.',
}

/**
 * Why the job's session isn't moving and how it continues, from the read's continuation; an
 * interrupted session says so first.
 */
function sessionReason(job: Job) {
  if (!continuationNeedsSaying(job.continuation, job.session_state)) {
    return undefined
  }
  const advice = continuationNote(job.continuation)
  if (advice === null) {
    return undefined
  }
  const interrupted = job.session_state === 'interrupted' && !job.continuation.stopped
  return interrupted ? `Interrupted. ${advice}` : advice
}

const blockerLabels: Record<NonNullable<Job['blocked_code']>, string> = {
  media_not_ready:
    'A photo or document this work uses isn’t ready: it is still being prepared, or it couldn’t be read. This retained input is no longer current.',
  media_input_capacity:
    'This lot has more photos, documents and notes than one session can take, so no new session can start for it. Remove some, or shorten its notes.',
  worker_version_conflict:
    'This retained attempt uses an older fixture version. Start a new attempt to continue.',
  unsupported_processing_input:
    'A session can’t take the attachment chosen for this lot’s Part. The lot waits until that attachment is set to Not chosen in Review.',
  retained_evidence_required:
    'This lot has no photo or note left to work from. It waits until you add a photo in Capture and choose this lot under “This evidence supports”. “Write a note” also works, but that note counts for every lot in the batch.',
}

/** A lot whose wait for a session failed may have been cut down since, and only Start tries again. */
const TOO_LARGE_TO_START =
  'This lot had more photos, documents and notes than one session can take, so none started. Remove some, or shorten its notes, then queue it again.'

function blockerAdvice(job: Job) {
  if (!job.blocked_code) {
    return undefined
  }
  const waited = job.attempt_id === undefined && job.state === 'failed'
  return waited ? TOO_LARGE_TO_START : blockerLabels[job.blocked_code]
}

export function ProcessingJobCard({
  job,
  batch,
  disabled,
  waitReason,
  cancel,
  chooseQuestion,
  session,
  paused = false,
  earlier,
  startFresh,
}: {
  job: Job
  batch: CaptureSnapshotDto
  disabled: boolean
  /** Why commands wait for a read still landing, given quietly instead of disabling. */
  waitReason?: string
  cancel: () => void
  chooseQuestion: (questionId: string) => void
  /** The session's steps and chat, for session profiles. */
  session?: ReactNode
  /** The batch's agents are paused, so queued work reads Paused. */
  paused?: boolean
  /** The job's earlier attempts, folded under its attempt line. */
  earlier?: ReactNode
  /** A failed or stopped session's Start fresh, with why it would be refused now. */
  startFresh?: { run: () => void; reason?: string }
}) {
  const subject = [...batch.lots, ...batch.parts].find((value) => value.id === job.subject_id)
  const cancellable =
    job.can_cancel ??
    [
      'queued',
      'running',
      'waiting_for_user',
      'waiting_for_login',
      'waiting_for_capacity',
      'interrupted',
    ].includes(job.state)
  // TODO(#544): on a server without continuations, an interrupted card falls back to "Start a new
  // attempt", though a message may continue the session.
  const reason = sessionReason(job) ?? STATE_REASON[job.state]
  const advice = blockerAdvice(job)
  const attemptLine =
    job.state === 'unclaimed'
      ? 'Waiting for a session.'
      : [
          job.attempt_number ? `Attempt ${job.attempt_number}` : 'Ended before a session took it',
          reason,
        ]
          .filter(Boolean)
          .join(' · ')
  return (
    <Panel>
      <Row>
        <Title>
          <Heading>
            {job.subject_id === null ? 'Whole batch' : (subject?.label ?? 'Retained subject')} ·{' '}
            {job.stage}
          </Heading>
          {job.proposals.length > 0 && (
            <HelpButton
              label="About candidates"
              explanation="Candidates are what the agent found. They never replace the values you chose."
            />
          )}
        </Title>
        <StatePill {...workPill(job.state, job.session_state ?? null, { paused })} />
      </Row>
      <Small>{attemptLine}</Small>
      {earlier}
      {advice && <Paragraph role="status">{advice}</Paragraph>}
      {job.proposals.map((proposal) => (
        <div key={proposal.id}>
          <Paragraph>
            <strong>
              {proposal.value.schema_version === 'examine-facts/1' ? 'Facts:' : 'Candidate:'}
            </strong>{' '}
            {proposal.value.summary}{' '}
            {proposal.currentness?.state === 'stale' && (
              <Pill tone="warn">Stale · {STALE_REASON[proposal.currentness.reason]}</Pill>
            )}
            {proposal.currentness?.state === 'provisional' && (
              <Pill tone="neutral">Question open</Pill>
            )}
          </Paragraph>
          <ProcessingSources proposal={proposal.value} />
        </div>
      ))}
      {job.questions
        .filter((question) => question.state === 'open')
        .map((question) => {
          const view = questionView(question)
          const assumptions = assumptionLine(view.steps.map((step) => step.assumption))

          return (
            // Each question keeps its own button beside it, so several stay distinguishable.
            <Question key={question.id}>
              <Paragraph>
                {view.title}
                <Small>
                  {questionKindLabel(stepKinds(view.steps))} · {view.reason}
                </Small>
                {assumptions && <Small>Continuing on: {assumptions}</Small>}
              </Paragraph>
              <Button disabled={disabled} onClick={() => chooseQuestion(question.id)}>
                Open this question
              </Button>
            </Question>
          )
        })}
      {session}
      <Actions>
        {cancellable && (
          <Button
            disabled={disabled && !waitReason}
            reasonDisplay="quiet"
            disabledReason={waitReason}
            onClick={cancel}
          >
            Cancel this attempt
          </Button>
        )}
        {startFresh && (
          <Button disabledReason={startFresh.reason} onClick={startFresh.run}>
            Start fresh
          </Button>
        )}
      </Actions>
    </Panel>
  )
}

const Row = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: ${space[8]};
  flex-wrap: wrap;
`

const Title = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[3]};
  margin-bottom: ${space[6]};
  ${Heading} {
    margin: 0;
  }
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[4]};
  &:empty {
    display: none;
  }
`

const Question = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
  > p {
    flex: 1 1 240px;
    min-width: 0;
    margin: 0;
    /* A question's title or assumption can hold a long unbroken word. */
    overflow-wrap: anywhere;
  }
`
