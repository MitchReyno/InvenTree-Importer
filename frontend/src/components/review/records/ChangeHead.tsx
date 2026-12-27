import type { ReactNode } from 'react'
import styled from 'styled-components'
import { RoundText } from '#/components/changes/RoundText'
import { Pill, Small } from '#/components/ui'
import type { Standing } from '#/records/change-standing'
import { color, space, typeVar } from '#/theme/generated/tokens'

/** A change's name and pill, what InvenTree has for it, then the sentence that goes with the pill. */
export function ChangeHead({
  batchId,
  title,
  standing,
  children,
}: {
  batchId: string
  title: string
  /** Absent for a company part when none is chosen. */
  standing?: Standing
  /** What InvenTree has. */
  children: ReactNode
}) {
  return (
    <>
      <Head>
        <strong>{title}</strong>
        {standing && <Pill tone={standing.tone}>{standing.pill}</Pill>}
      </Head>
      {children}
      <StandingText batchId={batchId} standing={standing} />
    </>
  )
}

/** The sentence that goes with a pill, whose round links to its page. */
export function StandingText({
  batchId,
  standing,
}: {
  batchId: string
  standing: Standing | undefined
}) {
  if (!standing?.text) {
    return null
  }
  const text = standing.round ? (
    <RoundText batchId={batchId} round={standing.round}>
      {standing.text}
    </RoundText>
  ) : (
    standing.text
  )
  return standing.moved ? <Moved>{text}</Moved> : <Small>{text}</Small>
}

const Head = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: ${space[3]};
`

const Moved = styled.span`
  color: ${color.warn};
  font-size: ${typeVar.small.size};
`
