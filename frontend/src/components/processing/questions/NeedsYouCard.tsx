import type { BatchAttentionDto } from '@invimport/contracts'
import styled from 'styled-components'
import { batchHref } from '#/navigation/batch-route'
import type { ProcessingSource } from '#/processing/source'
import { worstStanding, type Standing } from '#/queries/standing'
import { space } from '#/theme/generated/tokens'
import { NeedsYou, StandingNote } from '#/components/ui'
import { NeedsYouList } from '#/components/batches/NeedsYouList'
import { Muted, STEP_LABEL } from '#/components/processing/ProcessingParts'

/**
 * Everything the batch header counts, from the same attention read and list. Without that read,
 * only the agent questions this read holds show, and nothing claims the list is empty; a failed
 * read says the list is partial.
 */
export function NeedsYouCard({
  batchId,
  attention,
  standing,
  source,
  sourceStanding,
}: {
  batchId: string
  attention?: BatchAttentionDto
  /** How the attention read stands, whether or not its counts are shown. */
  standing: Standing
  source: ProcessingSource
  /** How the Processing read behind `source` stands. */
  sourceStanding: Standing
}) {
  if (attention) {
    if (attention.items.length === 0 && standing !== 'current') {
      return <StandingNote standing={standing} />
    }
    return (
      <>
        <StandingNote standing={standing} />
        <Inset>
          <NeedsYouList attention={attention} />
        </Inset>
      </>
    )
  }
  const unavailable = standing === 'unavailable'
  const partial = unavailable && (
    <Muted role="status">
      Needs you is unavailable, so Review and Changes items are not listed.
      {source.questions.length > 0 && ' Agent questions are shown.'}
    </Muted>
  )
  // Without the counts' read the list is still to be completed, even when its questions are current.
  const listed = unavailable ? sourceStanding : worstStanding([sourceStanding, 'updating'])
  if (source.questions.length === 0) {
    return partial || <StandingNote standing={listed} />
  }

  // The Processing read's own agent questions, oldest first.
  return (
    <>
      {partial}
      <StandingNote standing={listed} />
      <NeedsYou
        items={source.questions.map((question) => ({
          id: question.id,
          step: STEP_LABEL[question.step],
          title: question.title,
          kind: question.kind,
          assumption: [question.subject, question.assumption].filter(Boolean).join(' · '),
          href: batchHref(batchId, {
            tab: 'processing',
            step: question.step,
            questionId: question.id,
          }),
        }))}
      />
    </>
  )
}

/** The shared list's sections carry the popover's inset; in a card they sit on its padding. */
const Inset = styled.div`
  display: grid;
  margin: 0 calc(-1 * ${space[6]});
`
