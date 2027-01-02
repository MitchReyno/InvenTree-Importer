import type { ReactNode } from 'react'
import styled from 'styled-components'
import { sessionPageHref, batchHref } from '#/navigation/batch-route'
import type { ProcessingSource, SourceSession, WorkStep } from '#/processing/source'
import type { StepSummary } from '#/processing/lot-steps'
import type { Standing } from '#/queries/standing'
import { color, space, type } from '#/theme/generated/tokens'
import {
  linkTouchArea,
  onField,
  groundBehindOnField,
  PageStack,
  HelpButton,
  StandingNote,
  StatePill,
  type WorkState,
} from '#/components/ui'
import { Card, CardTitle, Muted, QuestionRows } from './ProcessingParts'
import { SessionRows } from './session/SessionRows'
import type { OpenSession, RowRecovery } from './session/SessionRowItem'
import type { MoreSessions } from '#/components/agents/LoadMore'

type Props = {
  batchId: string
  step: WorkStep
  source: ProcessingSource
  /** The batch's session list, one row per session with its earlier attempts, when read. */
  sessionList?: { rows: SourceSession[]; more: MoreSessions; standing: Standing }
  /** What a failed session's row offers to recover it. */
  sessionRecovery?: (session: SourceSession) => RowRecovery
  /** Jobs whose shown status line was read before the last status hint. */
  sessionStatusStale?: ReadonlySet<string>
  /** This step's own count and state, as its section below reads them. */
  summary: StepSummary
  /** How the page's states stand, its job cards' included. */
  standing: Standing
  /** The lot the address asks to focus, with its state at this step. */
  focus?: { label: string; state: WorkState; hasOutput: boolean }
  onOpenSession: OpenSession
  /** How the step works, behind a help button beside its heading. */
  help?: string
  /** A warning about the model the step's new sessions run, beside its heading. */
  modelWarning?: ReactNode
  /** The step's outputs: readings, sources, crops or matches. */
  /** The step's answered questions, folded below its open ones. */
  answered?: ReactNode
  children?: ReactNode
}

/**
 * Every step page has the same parts in the same places: its state, questions, sessions and
 * outputs. Values link to Review and evidence to Capture; the page never edits lots itself.
 */
export function StepPage({
  batchId,
  step,
  source,
  summary,
  standing,
  focus,
  onOpenSession,
  sessionList,
  sessionRecovery,
  sessionStatusStale,
  help,
  modelWarning,
  answered,
  children,
}: Props) {
  const progress = source.steps.find((item) => item.step === step)
  const questions = source.questions.filter((question) => question.step === step)

  const ofStep = (rows: readonly SourceSession[]) => rows.filter((session) => session.step === step)

  // The loaded session list is authoritative: it keeps a step's sessions while its lots wait again.
  const sessions = ofStep(sessionList?.rows ?? source.sessions)
  const anySessions = sessions.length > 0 || ofStep(source.sessions).length > 0
  const label = progress?.label ?? step
  const said = summary.absent && standing !== 'current' ? '' : summary.text

  return (
    <Page>
      <Head>
        <StatePill state={summary.state} />
        <Title>{label}</Title>
        {help && <HelpButton label={`About ${label}`} explanation={help} />}
        {modelWarning}
        <StandingNote standing={standing} />
        <FieldNote>{[said, sessionCount(sessions.length)].filter(Boolean).join(' · ')}</FieldNote>
        <CaptureLink href={batchHref(batchId, { tab: 'capture' })}>Evidence in Capture</CaptureLink>
      </Head>
      {focus && !focus.hasOutput && (
        <Focus aria-label={focus.label} data-focused-lot>
          <b>{focus.label}</b>
          {standing === 'current' ? (
            <span>No {label} output for this lot yet</span>
          ) : (
            <StandingNote standing={standing} />
          )}
          <StatePill state={focus.state} />
        </Focus>
      )}
      {(questions.length > 0 || answered) && (
        <Card aria-label="Questions">
          <CardTitle>Questions</CardTitle>
          {questions.length > 0 && <QuestionRows batchId={batchId} questions={questions} />}
          {answered}
        </Card>
      )}
      {(anySessions || sessionList?.more.canLoadMore) && (
        <Card aria-label="Sessions">
          <SessionsHead>
            <CardTitle>Sessions</CardTitle>
            {/* Without the list the rows are Processing's own, which the page's heading covers. */}
            {sessionList && <StandingNote standing={sessionList.standing} />}
          </SessionsHead>
          <SessionRows
            sessions={sessions}
            more={sessionList?.more}
            recovery={sessionRecovery}
            statusStale={sessionStatusStale}
            paused={source.paused}
            onOpen={onOpenSession}
            pageHref={(session) =>
              sessionPageHref(batchId, session.step, session.jobId, session.attemptId ?? null)
            }
          />
        </Card>
      )}
      {children && <Outputs aria-label="Outputs">{children}</Outputs>}
    </Page>
  )
}

const SessionsHead = styled.div`
  display: flex;
  align-items: baseline;
  gap: ${space[3]};
`

/** The step's own sessions, counted beside its lots; nothing when it has none. */
function sessionCount(count: number) {
  if (count === 0) {
    return ''
  }

  return count === 1 ? '1 session' : `${count} sessions`
}

const Page = styled(PageStack)``

const Head = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]} ${space[6]};
  a {
    margin-left: auto;
    color: ${color.accent};
    ${linkTouchArea}
  }
`

const Title = styled.h2`
  margin: 0;
  ${type.h2}
  ${onField}
`

/** The focused lot's entry while the step has no output for it, highlighted as its outputs are. */
const Focus = styled(Card)`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]} ${space[5]};
  border-color: ${color.accent};
  span {
    ${type.small}
    color: ${color.muted};
  }
`

const Outputs = styled.section`
  display: grid;
  gap: ${space[4]};
  min-width: 0;
`

/** Text placed directly on the page, which takes a ground patch behind the whole window. */
const FieldNote = styled(Muted)`
  ${onField}
`

// A backing without the patch's margin, so the link keeps its place at the end of the row.
const CaptureLink = styled.a`
  ${groundBehindOnField}
`
