import styled from 'styled-components'
import { useWritesBlocked } from '#/context'
import { Button, Small } from '#/components/ui'
import { space } from '#/theme/generated/tokens'

/**
 * A message to an agent whose send went unconfirmed: it may be queued, so it can only be sent again
 * exactly or let go. Shown wherever its form was, even once the session it names takes no more.
 */
export function UnconfirmedRequest({
  text,
  problem,
  busy = false,
  onRetry,
  onDiscard,
}: {
  text: string
  /** What stopped the last retry, when more is known than that it is unconfirmed. */
  problem?: string
  busy?: boolean
  onRetry: () => void
  onDiscard: () => void
}) {
  const blocked = useWritesBlocked() !== null
  return (
    <Notice role="alert">
      <Small>
        Sending “{text}” was not confirmed. It may already be queued; Retry can’t queue it twice.
        {problem && ` ${problem}`}
      </Small>
      <Row>
        <Button size="sm" busy={busy} disabled={blocked} onClick={onRetry}>
          Retry this message
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onDiscard}>
          Discard
        </Button>
      </Row>
    </Notice>
  )
}

/** A message found to have arrived, where no form is left to say so. */
export function QueuedRequest({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <Notice role="status">
      <Small>“{text}” was queued.</Small>
      <Row>
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </Row>
    </Notice>
  )
}

/** A message that queued nothing and has no form of its own to go back to. */
export function RefusedRequest({
  text,
  problem,
  onDismiss,
}: {
  text: string
  problem: string
  onDismiss: () => void
}) {
  return (
    <Notice role="alert">
      <Small>
        “{text}”: {problem}
      </Small>
      <Row>
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </Row>
    </Notice>
  )
}

const Notice = styled.div`
  display: grid;
  gap: ${space[2]};
`

const Row = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[3]};
`
