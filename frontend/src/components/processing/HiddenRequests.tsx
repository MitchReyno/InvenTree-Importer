import { QueuedRequest, RefusedRequest, UnconfirmedRequest } from './UnconfirmedRequest'
import { Small } from '#/components/ui'
import type { AgentRequest } from '#/processing/agent-requests'
import {
  useHiddenRequests,
  usePendingMessage,
  usePendingQueued,
} from '#/processing/pending-messages'
import { useAgentRequest } from '#/processing/useAgentRequest'

type Send = (request: AgentRequest, receiptOnly: boolean) => Promise<unknown>

/**
 * Messages sent or refused whose own control isn't on screen: another record is open, or the field,
 * conflict, record or photo they were about has gone. They can only be looked up or let go here.
 */
export function HiddenRequests({ prefix, send }: { prefix: string; send: Send }) {
  return useHiddenRequests(prefix).map((storeKey) => (
    <HiddenRequest key={storeKey} storeKey={storeKey} send={send} />
  ))
}

function HiddenRequest({ storeKey, send }: { storeKey: string; send: Send }) {
  const text = usePendingMessage(storeKey)
  const queued = usePendingQueued(storeKey)
  const request = useAgentRequest(storeKey, send)

  if (queued) {
    return <QueuedRequest text={queued} onDismiss={request.discard} />
  }
  if (request.busy) {
    return <Small role="status">Waiting to hear whether “{text}” was queued…</Small>
  }
  if (request.unconfirmed) {
    return (
      <UnconfirmedRequest
        text={text}
        problem={request.problem}
        onRetry={() => void request.retry(true)}
        onDiscard={request.discard}
      />
    )
  }

  return <RefusedRequest text={text} problem={request.problem} onDismiss={request.discard} />
}
