import type { ReactNode } from 'react'
import { Link } from './primitives'

type Props = {
  /** InvenTree's web address, or null while it isn't known. */
  base: string | null
  /** The record's page there, such as `web/part/12/`. */
  path: string
  children: ReactNode
}

/** A record's name, linked to its page in InvenTree when the address is known. */
export function TargetLink({ base, path, children }: Props) {
  return base ? <Link href={`${base}${path}`}>{children}</Link> : <>{children}</>
}
