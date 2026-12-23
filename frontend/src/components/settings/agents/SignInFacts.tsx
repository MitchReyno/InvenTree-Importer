import styled from 'styled-components'
import { EventTime, RelativeTime, useMinute } from '#/components/ui'
import { space } from '#/theme/generated/tokens'

type Props = {
  /** The card's status pill, in full. */
  status: string
  savedAt: string | null
  checkedAt: string | null
  /** When the provider refused the key the card shows. */
  refusedAt: string | null
  /** When a session last failed to sign in with the method the card shows. */
  failedAt: string | null
  /** Why the last Check again didn't run. */
  checkProblem: string | null
}

/**
 * What a provider card says of the credential it shows, in full: its rows keep their height by
 * cutting short what doesn't fit, so the sign-in help repeats it.
 */
export function SignInFacts({
  status,
  savedAt,
  checkedAt,
  refusedAt,
  failedAt,
  checkProblem,
}: Props) {
  const clock = useMinute()
  // The VM's clock, or a minute tick still due, can put a check after the page's clock; it
  // reads as just now rather than in the future.
  const checked = checkedAt ? Date.parse(checkedAt) : Number.NaN
  const now = Number.isNaN(checked) ? clock : Math.max(clock, checked)

  return (
    <Facts>
      <span>Status: {status}</span>
      {checkProblem && <span>{checkProblem}</span>}
      {refusedAt && (
        <span>
          Refused <EventTime at={refusedAt} />
        </span>
      )}
      {failedAt && (
        <span>
          Session sign-in failed <EventTime at={failedAt} />
        </span>
      )}
      {savedAt && (
        <span>
          Added <EventTime at={savedAt} />
        </span>
      )}
      {checkedAt && (
        <span>
          Checked <RelativeTime at={checkedAt} now={now} />
        </span>
      )}
    </Facts>
  )
}

const Facts = styled.p`
  display: flex;
  flex-direction: column;
  margin: ${space[2]} 0 0;
`
