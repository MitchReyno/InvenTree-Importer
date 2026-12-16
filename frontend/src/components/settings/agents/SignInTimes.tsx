import styled from 'styled-components'
import { EventTime, RelativeTime, useMinute } from '#/components/ui'
import { space } from '#/theme/generated/tokens'

type Props = { savedAt: string | null; checkedAt: string | null }

/** When the credential a provider card shows was saved and last checked, where the VM said. */
export function SignInTimes({ savedAt, checkedAt }: Props) {
  const clock = useMinute()
  if (!savedAt && !checkedAt) {
    return null
  }

  // The VM's clock, or a minute tick still due, can put a check after the page's clock; it
  // reads as just now rather than in the future.
  const checked = checkedAt ? Date.parse(checkedAt) : Number.NaN
  const now = Number.isNaN(checked) ? clock : Math.max(clock, checked)

  return (
    <Times>
      {savedAt && (
        <span>
          Saved <EventTime at={savedAt} />
        </span>
      )}
      {checkedAt && (
        <span>
          Checked <RelativeTime at={checkedAt} now={now} />
        </span>
      )}
    </Times>
  )
}

const Times = styled.p`
  display: flex;
  flex-direction: column;
  margin: ${space[2]} 0 0;
`
