import { Fragment, type ReactNode } from 'react'
import type { RoundRefDto } from '@invimport/contracts'
import { Link } from '#/components/ui'
import { batchHref } from '#/navigation/batch-route'

interface Props {
  batchId: string
  round: RoundRefDto
  /** The page a sentence sends the operator to, which its name links to. */
  place?: { name: string; href: string }
  /** A sentence that names the round, such as “Prepared again in round 3.” */
  children: string
}

/**
 * A sentence whose round links to its page in Added, unless the reader can't open that round, and
 * whose place links to that page.
 */
export function RoundText({ batchId, round, place, children }: Props) {
  let rest = children
  const parts: ReactNode[] = []

  const link = (start: number, length: number, href: string) => {
    if (start >= 0) {
      const end = start + length
      parts.push(rest.slice(0, start), <Link href={href}>{rest.slice(start, end)}</Link>)
      rest = rest.slice(end)
    }
  }

  const name = `round ${round.round_number}`
  if (round.run_id !== null) {
    const href = batchHref(batchId, { tab: 'changes', view: 'added', runId: round.run_id })
    link(rest.toLowerCase().indexOf(name), name.length, href)
  }
  if (place) {
    link(rest.lastIndexOf(place.name), place.name.length, place.href)
  }
  return [...parts, rest].map((part, index) => <Fragment key={index}>{part}</Fragment>)
}
