import type { RoundRefDto } from '@invimport/contracts'
import { Link } from '#/components/ui'
import { batchHref } from '#/navigation/batch-route'

interface Props {
  batchId: string
  round: RoundRefDto
  /** A sentence that names the round, such as “Prepared again in round 3.” */
  children: string
}

/** A sentence whose round links to its page in Added, unless the reader can't open that round. */
export function RoundText({ batchId, round, children }: Props) {
  const name = `round ${round.round_number}`
  const start = children.toLowerCase().indexOf(name)
  if (round.run_id === null || start < 0) {
    return children
  }
  const end = start + name.length
  const href = batchHref(batchId, { tab: 'changes', view: 'added', runId: round.run_id })
  return (
    <>
      {children.slice(0, start)}
      <Link href={href}>{children.slice(start, end)}</Link>
      {children.slice(end)}
    </>
  )
}
