import { Link } from '#/components/ui'

/** The page with the control for what stopped a step. */
export interface Fix {
  place: string
  href: string
  /** What is changed there. */
  title: string
}

export function FixLink({ fix }: { fix: Fix | undefined }) {
  return fix ? (
    <Link href={fix.href}>
      See in {fix.place}: {fix.title}
    </Link>
  ) : null
}
