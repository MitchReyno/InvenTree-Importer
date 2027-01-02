import type { ReactNode } from 'react'
import styled from 'styled-components'
import type { FailureLoader } from '#/components/agents/SessionFailureDetails'
import type { RawOutputReader } from '#/components/agents/RawOutputDialog'
import type { ConversationItem } from '#/processing/session-history'
import { color, radius, space } from '#/theme/generated/tokens'
import { AttemptDivider, type FreshAction } from './AttemptDivider'
import { AnswerBubble } from './AnswerBubble'
import type { BriefLoader } from '#/components/processing/brief/BriefCard'
import { SessionBriefs } from '#/components/processing/brief/SessionBriefs'
import { ChatBubble } from './ChatBubble'
import { ChatDelivery } from './ChatDelivery'
import { HistoryEntry } from '#/components/processing/history/HistoryEntry'
import type { HistoryContext } from '#/components/processing/history/HistoryLink'
import { HistoryRow } from '#/components/processing/history/HistoryRow'
import { STEP_LABEL } from '#/components/processing/ProcessingParts'

export type ConversationRowProps = {
  item: ConversationItem
  context: HistoryContext
  /**
   * The form that answers a question in place, on the session page; it keeps an unsaved draft
   * after it closes. The drawer answers above its history, so it has none.
   */
  answerForm?: (questionId: string) => ReactNode
  loadFailure?: FailureLoader
  rawOutput?: RawOutputReader
  /** Start fresh beside the current attempt's failure, where one is offered. */
  startFresh?: FreshAction
  /** Reads an attempt's brief, on the session page; the drawer shows none. */
  loadBrief?: BriefLoader
  /** Names a lot, for the briefs of a session of several. */
  lotLabel?: (lotId: string) => string
}

/**
 * One row of a session's history: a divider, the brief an attempt started from, a chat bubble, a
 * question card or a history row.
 */
export function ConversationRow({
  item,
  context,
  answerForm,
  loadFailure,
  rawOutput,
  startFresh,
  loadBrief,
  lotLabel,
}: ConversationRowProps) {
  if (item.kind === 'attempt') {
    return (
      <AttemptDivider
        attempt={item.attempt}
        jobId={context.jobId}
        clockOnly={context.daysShown}
        loadFailure={loadFailure}
        rawOutput={rawOutput}
        startFresh={startFresh?.attemptId === item.attempt.id ? startFresh : undefined}
      />
    )
  }
  if (item.kind === 'brief') {
    return loadBrief ? (
      <SessionBriefs reference={item.ref} context={context} load={loadBrief} lotLabel={lotLabel} />
    ) : null
  }
  if (item.kind !== 'entry') {
    return <HistoryRow item={item} context={context} />
  }
  const { entry } = item
  const { details } = entry
  if (details.kind === 'chat' || details.kind === 'reply') {
    const mine = entry.who !== 'agent'
    return (
      <ChatBubble
        id={entry.id}
        mine={mine}
        author={mine ? 'You' : (STEP_LABEL[context.step] ?? 'Agent')}
        text={details.text}
        at={entry.at}
        clockOnly={context.daysShown}
        delivery={entry.who !== 'agent' && <ChatDelivery entry={entry} context={context} />}
      />
    )
  }
  if (details.kind === 'answer') {
    return <AnswerBubble entry={entry} context={context} />
  }
  if (details.kind === 'question' && answerForm) {
    return (
      <Card data-question-card={details.question_id}>
        <HistoryEntry entry={entry} context={context} />
        {answerForm(details.question_id)}
      </Card>
    )
  }
  return <HistoryEntry entry={entry} context={context} />
}

const Card = styled.div`
  display: grid;
  gap: ${space[4]};
  padding: ${space[4]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
  min-width: 0;
`
