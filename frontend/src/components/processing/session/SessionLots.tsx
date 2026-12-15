import styled from 'styled-components'
import type { SessionLot } from '#/processing/source'
import { color, space, type } from '#/theme/generated/tokens'
import { LotStatusPill } from '#/components/processing/LotStatusPill'

type Props = {
  lots: readonly SessionLot[]
  paused: boolean
  /** Names the list for assistive technology, as in "Lots in Research · 3 lots". */
  label: string
}

/** The lots a group's session serves, each with where it stands in that session. */
export function SessionLots({ lots, paused, label }: Props) {
  return (
    <LotList aria-label={label}>
      {lots.map((lot) => (
        <li key={lot.lotId}>
          <LotName>{lot.label}</LotName>
          <LotStatusPill status={lot.status} paused={paused} />
        </li>
      ))}
    </LotList>
  )
}

const LotList = styled.ul`
  display: flex;
  flex-direction: column;
  gap: ${space[2]};
  margin: 0;
  padding: 0;
  list-style: none;
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${space[3]};
  }
`

const LotName = styled.span`
  ${type.small}
  color: ${color.fg};
  overflow-wrap: anywhere;
`
