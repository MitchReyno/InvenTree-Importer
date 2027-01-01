import { useRef } from 'react'
import styled from 'styled-components'
import { questionView } from '@invimport/contracts'
import { Button, Link, Small } from '#/components/ui'
import { batchHref } from '#/navigation/batch-route'
import type { OpenQuestion } from '#/operator/review-model'
import { useLinkFocus } from '#/operator/useLinkFocus'
import { askedBeforeIdentity } from '#/processing/question-closure'
import { useIdentityRevision } from '#/processing/useIdentityRevision'
import { STEP_LABELS } from '#/records/model'
import { space } from '#/theme/generated/tokens'
import { clearOfFooter } from './line-strip'
import { QuestionLine } from './QuestionLine'

type Props = {
  batchId: string
  /** The question to offer, if the lot has one. */
  question: OpenQuestion | null
  /** Why answering waits, such as the question coming from a read still landing. */
  waitReason?: string
  /** An answer to another of the lot's questions is open. */
  answeringAnother?: boolean
  /** Opens the answer in place; absent while it is open, or where it can't be answered. */
  onAnswer?: () => void
  /** Takes the operator to the question, once; `onFocused` is told when that is done. */
  focus?: boolean
  onFocused?: () => void
}

/** A lot's open agent question, saying whether the lot's approval waits for the answer. */
export function AgentQuestion({
  batchId,
  question,
  waitReason,
  answeringAnother = false,
  onAnswer,
  focus = false,
  onFocused,
}: Props) {
  const block = useRef<HTMLDivElement>(null)
  useLinkFocus(block, {
    active: focus,
    found: question !== null,
    known: waitReason !== 'Updating…',
    onSpent: onFocused,
  })

  const identity = useIdentityRevision(
    batchId,
    question?.question.identity_revision ? (question.question.subject_id ?? undefined) : undefined,
  )

  if (!question) {
    return null
  }

  const asked = question.question
  const agent = STEP_LABELS[question.step] ?? question.step

  return (
    <Block ref={block} tabIndex={-1}>
      {asked.blocks_approval ? (
        <>
          <QuestionLine
            line="holds_approval"
            field="This lot"
            prompt={questionView(asked).title}
            open
          />
          <Small>
            {answeringAnother && !onAnswer
              ? `Another question, from the ${agent} agent, holds this lot’s approval. Send or discard your answer below first.`
              : `This lot can’t be approved until you answer the ${agent} agent’s question.`}
          </Small>
        </>
      ) : (
        <span>Processing has an open question about this lot.</span>
      )}
      {askedBeforeIdentity(asked, identity) && (
        <Small>It was asked before the lot’s identity changed. You can still answer it.</Small>
      )}
      <Actions>
        {onAnswer && (
          <Button size="sm" reasonDisplay="quiet" disabledReason={waitReason} onClick={onAnswer}>
            Answer here
          </Button>
        )}
        <Link
          href={batchHref(batchId, {
            tab: 'processing',
            step: question.step,
            questionId: question.id,
          })}
        >
          Answer the open question
        </Link>
      </Actions>
    </Block>
  )
}

const Block = styled.div`
  display: grid;
  gap: ${space[3]};
  min-width: 0;
  margin: ${space[4]} 0;
  ${clearOfFooter}
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`
