import { useEffect, useRef } from 'react'
import styled from 'styled-components'
import { questionView } from '@invimport/contracts'
import { Button, Link, Small } from '#/components/ui'
import { batchHref } from '#/navigation/batch-route'
import type { OpenQuestion } from '#/operator/review-model'
import { STEP_LABELS } from '#/records/model'
import { space } from '#/theme/generated/tokens'
import { QuestionLine } from './QuestionLine'

type Props = {
  batchId: string
  /** The question to offer, if the lot has one. */
  question: OpenQuestion | null
  /** Why answering waits, such as the question coming from a read still landing. */
  waitReason?: string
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
  onAnswer,
  focus = false,
  onFocused,
}: Props) {
  const block = useRef<HTMLDivElement>(null)
  const found = question !== null
  const read = waitReason === undefined
  useEffect(() => {
    if (!focus || (!found && !read)) {
      return
    }
    // Focus scrolls it into view; a question answered meanwhile has nowhere to go.
    if (found) {
      block.current?.focus()
    }
    onFocused?.()
  }, [focus, found, read, onFocused])

  if (!question) {
    return null
  }

  return (
    <Block ref={block} tabIndex={-1}>
      {question.question.blocks_approval ? (
        <>
          <QuestionLine
            line="holds_approval"
            field="This lot"
            prompt={questionView(question.question).title}
            open
          />
          <Small>
            This lot can’t be approved until you answer the{' '}
            {STEP_LABELS[question.step] ?? question.step} agent’s question.
          </Small>
        </>
      ) : (
        <span>Processing has an open question about this lot.</span>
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
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`
