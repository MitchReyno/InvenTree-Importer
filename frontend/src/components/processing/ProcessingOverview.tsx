import type { ReactNode } from 'react'
import type { BatchAttentionDto } from '@invimport/contracts'
import styled from 'styled-components'
import { sessionPageHref, batchHref } from '#/navigation/batch-route'
import type { ProcessingSource, SourceSession, StepProgress } from '#/processing/source'
import type { LotSteps } from '#/processing/lot-steps'
import { worstStanding, type Standing } from '#/queries/standing'
import { color, space, type, typeVar } from '#/theme/generated/tokens'
import {
  AiMark,
  linkTouchArea,
  Count,
  ProgressSegments,
  type ProgressStep,
  HelpButton,
  StandingNote,
} from '#/components/ui'
import { PauseButton } from '#/components/agents/PauseButton'
import { stageSegment } from '#/header/workSegments'
import { Card, CardTitle, Muted, plural } from './ProcessingParts'
import { SessionRows } from './session/SessionRows'
import type { OpenSession, RowRecovery } from './session/SessionRowItem'
import type { MoreSessions } from '#/components/agents/LoadMore'
import { LotTable } from './LotTable'
import { NeedsYouCard } from './questions/NeedsYouCard'

type Props = {
  batchId: string
  source: ProcessingSource
  /** The batch's session list, one row per session with its earlier attempts, when read. */
  sessionList?: { rows: SourceSession[]; more: MoreSessions }
  /** How the session list's read stands, before it has given any rows too. */
  sessionsStanding?: Standing
  /** What a failed session's row offers to recover it. */
  sessionRecovery?: (session: SourceSession) => RowRecovery
  /** Jobs whose shown status line was read before the last status hint. */
  sessionStatusStale?: ReadonlySet<string>
  /** The batch instruction field, owned by the workspace that saves it. */
  instructions: ReactNode
  /** The recent activity card's content. */
  activity: ReactNode
  /** Starting work by hand, folded under the instructions. */
  queue?: ReactNode
  /** The batch attention read the header counts from; absent while it loads or has failed. */
  attention?: BatchAttentionDto
  /** How the attention read stands; once it fails, Needs you cannot list everything. */
  attentionStanding?: Standing
  /** Each live lot's Research and Images state. */
  lots: LotSteps[]
  /** How many sessions may run at once, from the agent settings. */
  sessionLimit?: number
  /** How the settings read behind that limit stands. */
  limitStanding?: Standing
  /** Whether the batch's sessions are paused, and how to pause or resume them. */
  pause?: {
    paused: boolean
    /** Why Pause or Resume waits, such as a read still landing; absent when it is available. */
    unavailableReason?: string
    /** Checked when pressed; a press before a settled read does nothing. */
    readyNow?: () => boolean
    change: (paused: boolean) => Promise<unknown>
  }
  /** The batch is paused, as its read last said; its unfinished steps draw as paused. */
  paused?: boolean
  /** How the headline, the steps and the lots stand. */
  standing: Standing
  /** The bars stay still while the read they come from is not current. */
  still?: boolean
  onOpenSession: OpenSession
}

/** A step's bar, with the same states and fill as the masthead's activity popover. */
function segment(step: StepProgress, paused: boolean): ProgressStep {
  const counts = {
    jobs: step.jobs,
    ready: step.ready,
    running: step.running,
    waiting: step.waiting,
    queued: step.queued,
    questions: step.questions,
    failed: step.failed,
    ready_lots: step.readyLots,
  }
  return { ...stageSegment(step.step, counts, step.lots, paused), label: step.label }
}

/** How many agents work; that none do is said only from a current read. */
function headline(working: number, standing: Standing) {
  if (working) {
    return `${plural(working, 'agent')} working`
  }

  return standing === 'current' ? 'No agents working' : 'Progress'
}

/**
 * Processing at a glance, after the canvas: progress across the top, then what needs the operator
 * and what happened, with the batch's sessions and instructions beside them.
 */
export function ProcessingOverview({
  batchId,
  source,
  instructions,
  activity,
  queue,
  attention,
  attentionStanding = 'updating',
  lots,
  sessionLimit,
  limitStanding = 'current',
  pause,
  paused = false,
  standing,
  still = false,
  onOpenSession,
  sessionList,
  sessionsStanding = 'current',
  sessionRecovery,
  sessionStatusStale,
}: Props) {
  // The loaded session list is authoritative: it keeps sessions whose lots wait for another claim.
  const sessions = sessionList?.rows ?? source.sessions
  const runningSessions = source.sessions.filter((session) => session.state === 'running').length
  const working = source.sessions.length
    ? runningSessions
    : source.steps.reduce((total, step) => total + step.running, 0)
  const waiting = source.sessions.filter((session) => session.state === 'waiting_input').length
  const hasSessions =
    sessions.length > 0 ||
    source.sessions.length > 0 ||
    sessionList?.more.canLoadMore ||
    sessionsStanding === 'unavailable'
  const needsHere = attention?.items_truncated
    ? 0
    : (attention?.items.filter((item) => item.tab === 'processing').length ?? 0)

  return (
    <Page>
      <Card aria-label="Progress">
        <TitleRow>
          <CardTitle>{headline(working, standing)}</CardTitle>
          {waiting > 0 && <Muted>{waiting} waiting for you</Muted>}
          <StandingNote standing={standing} />
          <HelpButton
            label="About Processing"
            explanation="Agents work on the server. Closing this browser does not cancel saved work."
          />
          {pause && (hasSessions || pause.paused) && (
            <PauseSlot>
              <PauseButton
                paused={pause.paused}
                change={pause.change}
                unavailableReason={pause.unavailableReason}
                readyNow={pause.readyNow}
              />
            </PauseSlot>
          )}
        </TitleRow>
        {pause?.paused && standing === 'current' && (
          <Muted>Paused: no session starts new work until you resume.</Muted>
        )}
        <div>
          <ProgressSegments
            size="lg"
            still={still}
            steps={source.steps.map((step) => segment(step, paused))}
          />
          <StepLabels aria-label="Steps">
            {source.steps.map((step) => (
              <li key={step.step}>
                <a href={batchHref(batchId, { tab: 'processing', step: step.step })}>
                  {step.label}
                  {step.jobs > 0 && <Muted>{` ${step.ready} of ${step.jobs}`}</Muted>}
                </a>
              </li>
            ))}
          </StepLabels>
        </div>
      </Card>

      <Columns>
        <Main>
          <Card aria-label="Needs you">
            <TitleRow>
              <CardTitle>Needs you</CardTitle>
              {needsHere > 0 && <Count value={needsHere} />}
            </TitleRow>
            <NeedsYouCard
              batchId={batchId}
              attention={attention}
              standing={attentionStanding}
              source={source}
              sourceStanding={standing}
            />
          </Card>

          {lots.length > 0 && (
            <Card aria-label="Lots">
              <CardTitle>Lots</CardTitle>
              <LotTable batchId={batchId} lots={lots} />
            </Card>
          )}

          <Card aria-label="Recent activity">
            <CardTitle>Recent activity</CardTitle>
            {activity}
          </Card>
        </Main>

        <Aside>
          {hasSessions && (
            <Card aria-label="Agent sessions">
              <TitleRow>
                <CardTitle>
                  <AiMark>Agent sessions</AiMark>
                </CardTitle>
                <Count value={sessions.length} />
                <StandingNote
                  standing={worstStanding([
                    // The rows are the session list's; who is working comes from Processing.
                    standing,
                    sessionsStanding,
                    sessionLimit === undefined ? 'current' : limitStanding,
                  ])}
                />
                {sessionLimit !== undefined && <Muted>limit {sessionLimit}</Muted>}
              </TitleRow>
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
              <SmallLink href="#agents">All sessions, every batch</SmallLink>
            </Card>
          )}
          <Card aria-label="Instructions">
            {instructions}
            {queue}
          </Card>
        </Aside>
      </Columns>
    </Page>
  )
}

const Page = styled.div`
  display: grid;
  gap: ${space[7]};
  min-width: 0;
`

// The canvas's flex bases, as on Capture: the main column takes the room until both no longer fit.
const Columns = styled.div`
  display: flex;
  flex-wrap: wrap;
  /* Wrapped, the columns are stacked page sections and take the page gap. */
  gap: ${space[7]} ${space[9]};
  align-items: flex-start;
`

const Main = styled.div`
  flex: 999 1 600px;
  display: grid;
  gap: ${space[7]};
  min-width: 0;
`

const Aside = styled.aside`
  flex: 1 1 380px;
  display: grid;
  gap: ${space[6]};
  min-width: 0;
`

const TitleRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
  ${CardTitle} {
    margin: 0;
  }
`

/** One column per segment of the bar above, with its gap, so each label sits under its own. */
const StepLabels = styled.ul`
  display: flex;
  gap: ${space[1]};
  margin: ${space[3]} 0 0;
  padding: 0;
  list-style: none;
  li {
    flex: 1;
    display: grid;
    justify-items: start;
    min-width: 0;
  }
  a {
    color: ${color.fg};
    font-size: ${typeVar.small.size};
    font-weight: ${typeVar.bodyStrong.weight};
    ${linkTouchArea}
  }
  ${Muted} {
    display: block;
    font-weight: ${typeVar.small.weight};
  }
`

const PauseSlot = styled.span`
  margin-left: auto;
`

const SmallLink = styled.a`
  ${type.small}
  color: ${color.accent};
  ${linkTouchArea}
`
