import { StandingNote, StatePill } from '#/components/ui'
import { attemptPill } from '#/header/workSegments'
import type { Standing } from '#/queries/standing'

/** A session's state in its drawer's and page's headers, and how the read it comes from stands. */
export function SessionState({
  facts,
  standing,
}: {
  facts: Parameters<typeof attemptPill>[0]
  standing: Standing
}) {
  return (
    <>
      <StatePill {...attemptPill(facts)} />
      <StandingNote standing={standing} />
    </>
  )
}
