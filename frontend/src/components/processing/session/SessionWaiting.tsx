import styled from 'styled-components'
import { Button } from '#/components/ui'
import { color, space } from '#/theme/generated/tokens'

/** The way to a waiting session's question when none of the loaded entries holds it. */
export function SessionWaiting({ href }: { href: string }) {
  return (
    <Waiting>
      <span>This session is waiting for your answer.</span>
      <Button as="a" size="sm" variant="primary" href={href}>
        Open its question
      </Button>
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
