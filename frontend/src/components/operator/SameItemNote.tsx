import { useId, type ReactNode } from 'react'
import { Small } from '#/components/ui'
import { joinNames } from '#/media/removal'

interface Props {
  /** The regions whose same-item mark a move would end; with none, nothing is said. */
  others: string[]
  /** What moves the region, described by the id it is given. */
  children: (describedBy: string | undefined) => ReactNode
  /** Says it under the control, where the control's own label comes first. */
  below?: boolean
}

/** Says beside what moves a region which mark that ends, so it is never ended unseen. */
export function SameItemNote({ others, children, below = false }: Props) {
  const id = useId()
  const note = others.length > 0 && (
    <Small id={id}>Same item as {joinNames(others)}. Moving it ends that.</Small>
  )
  return (
    <>
      {!below && note}
      {children(note ? id : undefined)}
      {below && note}
    </>
  )
}
