import { Small } from '#/components/ui'
import type { Standing } from '#/queries/standing'
import { NotOfferedPill } from './NotOfferedPill'

const CHECK = { updating: 'Checking the step’s model…', unavailable: 'Model check unavailable' }

/** What a step page says of its model: that it isn't offered, or that this can't be told yet. */
export function ModelWarning({
  name,
  standing,
}: {
  /** The model last found missing from its provider's list. */
  name: string | null
  standing: Standing
}) {
  return (
    <>
      {name && <NotOfferedPill name={name} />}
      {standing !== 'current' && <Small>{CHECK[standing]}</Small>}
    </>
  )
}
