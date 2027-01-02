import styled from 'styled-components'
import { Spinner } from '#/components/ui'
import { color, space } from '#/theme/generated/tokens'

const DOING = {
  working: 'The agent is working. What it does will show here.',
  waiting: 'Waiting to start. What the agent does will show here.',
  ended: 'This session recorded nothing.',
  // True whether the history is still refreshing or its refresh failed, which the header says.
  behind: 'This session has ended. What it did hasn’t loaded yet.',
}

/** What a session that has done nothing yet is doing, so a busy one doesn't look stuck. */
export function SessionStart({ doing }: { doing: keyof typeof DOING }) {
  return (
    <Start role="status">
      {doing === 'working' && <Spinner />}
      {DOING[doing]}
    </Start>
  )
}

const Start = styled.div`
  display: flex;
  align-items: center;
  justify-content: center;
  gap: ${space[4]};
  padding: ${space[10]} ${space[5]};
  color: ${color.muted};
`
