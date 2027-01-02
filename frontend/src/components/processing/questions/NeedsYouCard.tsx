import type { BatchAttentionDto } from '@invimport/contracts'
import styled from 'styled-components'
import { batchHref } from '#/navigation/batch-route'
import type { ProcessingSource } from '#/processing/source'
import { worstStanding, type Standing } from '#/queries/standing'
import { size, space } from '#/theme/generated/tokens'
import { Count, Link, media, NeedsYou, StandingNote } from '#/components/ui'
import { tabRows } from '#/components/batches/NeedsYouList'
import { CardTitle, Muted, STEP_LABEL } from '#/components/processing/ProcessingParts'

const OTHER_TABS = [
  { tab: 'review', title: 'Review' },
  { tab: 'changes', title: 'Changes' },
] as const

/**
 * What needs the operator in Processing, and how much more waits on the other tabs, so together
 * they match the batch header's count from the same attention read. Without that read,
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
  // The Processing read's own agent questions, oldest first.
  const asked = source.questions.map((question) => ({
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
  }))

  if (attention) {
    // Only a current and whole list can say that nothing waits. Any other can be missing an item.
    const complete = standing === 'current' && !attention.items_truncated
    const listed = tabRows(attention, 'processing')
    // Both reads hold every open agent question, so they differ only when one is behind. Neither
    // says which, and a question shown once too long is safer than one left out.
    const early = asked.filter(({ href }) => !listed.some((row) => row.href === href))
    // Only questions name their step; they lead the list.
    const here = [
      ...listed.filter(({ step }) => step),
      ...early,
      ...listed.filter(({ step }) => !step),
    ]
    const elsewhere = OTHER_TABS.map((other) => ({
      ...other,
      rows: tabRows(attention, other.tab),
    })).filter(({ rows }) => rows.length > 0)

    return (
      <>
        <Heading count={attention.items_truncated ? 0 : here.length} />
        <StandingNote
          standing={early.length > 0 ? worstStanding([standing, sourceStanding]) : standing}
        />
        <Inset>{here.length > 0 && <NeedsYou items={here} />}</Inset>
        {here.length === 0 && complete && (
          <Muted>{elsewhere.length > 0 ? 'Nothing here needs you.' : 'Nothing needs you.'}</Muted>
        )}
        {elsewhere.map(({ tab, title, rows }) => (
          <More key={tab}>
            <Link href={rows[0].href}>
              {attention.items_truncated
                ? `Open ${title}`
                : `${rows.length} ${here.length > 0 ? 'more ' : ''}in ${title}`}
            </Link>
          </More>
        ))}
        {attention.items_truncated && (
          <Muted>Not everything is listed here. Each tab shows its own.</Muted>
        )}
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
    return (
      <>
        <Heading />
        {partial || <StandingNote standing={listed} />}
      </>
    )
  }

  return (
    <>
      <Heading />
      {partial}
      <StandingNote standing={listed} />
      <NeedsYou items={asked} />
    </>
  )
}

/** The card's title, with how many rows it lists when that is all of them. */
function Heading({ count = 0 }: { count?: number }) {
  return (
    <Title>
      <CardTitle>Needs you</CardTitle>
      {count > 0 && <Count value={count} />}
    </Title>
  )
}

const Title = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[4]};
`

/** The list's rows carry the popover's inset; in a card they sit on its padding. */
const Inset = styled.div`
  display: grid;
  margin: 0 calc(-1 * ${space[6]});
`

/** Each link keeps a touch row of its own, so two never overlap. */
const More = styled.p`
  margin: 0;
  ${media.compact} {
    display: flex;
    align-items: center;
    min-height: ${size.touch};
  }
`
