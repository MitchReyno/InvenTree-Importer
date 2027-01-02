import type { Standing } from '#/queries/standing'
import { Small } from './primitives'
import { StandingNote } from './StandingNote'

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** When a value kept elsewhere was last read, and whether it is being read again or couldn't be. */
export function LastChecked({ at, standing }: { at: number; standing: Standing }) {
  return (
    <Small>
      Last checked at {clock(at)} <StandingNote standing={standing} />
    </Small>
  )
}
