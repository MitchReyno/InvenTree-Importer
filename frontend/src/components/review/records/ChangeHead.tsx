import type { ReactNode } from 'react'
import styled from 'styled-components'
import { Pill, Small } from '#/components/ui'
import type { Standing } from '#/records/change-standing'
import { color, space, typeVar } from '#/theme/generated/tokens'

/** A change's name and pill, what InvenTree has for it, then the sentence that goes with the pill. */
export function ChangeHead({
  title,
  standing,
  children,
}: {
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
      {standing?.text &&
        (standing.moved ? <Moved>{standing.text}</Moved> : <Small>{standing.text}</Small>)}
    </>
  )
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
