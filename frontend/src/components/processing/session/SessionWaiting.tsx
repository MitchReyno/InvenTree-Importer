import styled from 'styled-components'
import { Button } from '#/components/ui'
import { color, space } from '#/theme/generated/tokens'

type Props = {
  /** The read that says it waits can't be made now, so it may have moved on. */
  lastKnown?: boolean
} & ({ href: string; text: string } | { show: () => void })

/** The way to a waiting session's question while its card isn't on screen. */
export function SessionWaiting(props: Props) {
  return (
    <Waiting>
      <span>
        {props.lastKnown
          ? 'This session was waiting for your answer when last checked.'
          : 'This session is waiting for your answer.'}
      </span>
      {'show' in props ? (
        <Button size="sm" variant="primary" onClick={props.show}>
          Show its question
        </Button>
      ) : (
        <Button as="a" size="sm" variant="primary" href={props.href}>
          {props.text}
        </Button>
      )}
    </Waiting>
  )
}

const Waiting = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: ${space[4]};
  padding: ${space[5]} ${space[6]};
  border-top: 1px solid ${color.line};
  background: ${color.warnWeak};
`
