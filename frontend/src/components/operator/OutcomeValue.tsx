import type { ReactNode } from 'react'
import styled from 'styled-components'
import type { ValueUse } from '#/records/outcome-words'
import { color, space, typeVar } from '#/theme/generated/tokens'

type Props = {
  used?: ValueUse
  /** Adds "Unconfirmed" after a provisional value, where the row has room for it. */
  full?: boolean
  children: ReactNode
}

/**
 * An agent's value, marked by how it is used. The mark is style alone, so copying the value copies
 * only the value: its words are in the chip beside it, or follow it in a full row.
 */
export function OutcomeValue({ used, full = false, children }: Props) {
  if (used === 'provisional') {
    return (
      <Marked>
        <Provisional data-used="provisional">{children}</Provisional>
        {full && <Unconfirmed>Unconfirmed</Unconfirmed>}
      </Marked>
    )
  }

  if (used === 'held' || used === 'shown') {
    return <Muted data-used={used}>{children}</Muted>
  }

  return <Plain>{children}</Plain>
}

const Marked = styled.span`
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: ${space[4]};
  min-width: 0;
`

const Plain = styled.span`
  overflow-wrap: anywhere;
`

const Provisional = styled(Plain)`
  font-style: italic;
  text-decoration: underline dashed ${color.muted};
  text-decoration-thickness: 1.5px;
  text-underline-offset: 4px;
  &::after {
    content: '?';
    display: inline-block;
    margin-left: 1px;
    color: ${color.muted};
    font-weight: ${typeVar.bodyStrong.weight};
  }
`

const Muted = styled(Plain)`
  color: ${color.muted};
`

const Unconfirmed = styled.span`
  color: ${color.muted};
  font-size: ${typeVar.small.size};
  font-style: italic;
  user-select: none;
`
