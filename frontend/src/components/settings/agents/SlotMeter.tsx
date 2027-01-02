import styled from 'styled-components'
import type { AgentSessionListDto } from '@invimport/contracts'
import { Link, Small, StandingNote } from '#/components/ui'
import { worstStanding, type Standing } from '#/queries/standing'
import { space, typeVar } from '#/theme/generated/tokens'

type SlotMeterProps = {
  list: AgentSessionListDto | undefined
  /** How the list read behind the counts stands. */
  standing: Standing
  /** The saved limit, which the server applies; an unsaved stepper value isn't in force yet. */
  limit: number
  limitStanding: Standing
}

/** "3 of 3 in use · 1 queued", from the agent sessions list, with a link to it. */
export function SlotMeter({ list, standing, limit, limitStanding }: SlotMeterProps) {
  if (standing === 'unavailable') {
    return <Small>Slot use unavailable.</Small>
  }
  if (!list) {
    return null
  }
  // Counted by the server across every session, whatever page or filter a list shows.
  const inUse = list.totals.slots_in_use
  const queued = list.totals.queued
  // A limit that can't be read is left out, rather than shown as the one in force.
  const used =
    limitStanding === 'unavailable'
      ? `${inUse} in use · limit unavailable`
      : `${inUse} of ${limit} in use`

  return (
    <Meter>
      <span>{queued > 0 ? `${used} · ${queued} queued` : used}</span>
      <StandingNote
        standing={
          limitStanding === 'unavailable' ? standing : worstStanding([standing, limitStanding])
        }
      />
      <Link href="#agents">See sessions</Link>
    </Meter>
  )
}

const Meter = styled.span`
  display: inline-flex;
  flex-wrap: wrap;
  gap: ${space[4]};
  font-size: ${typeVar.small.size};
`
