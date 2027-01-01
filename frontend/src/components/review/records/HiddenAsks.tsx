import {
  QueuedRequest,
  RefusedRequest,
  UnconfirmedRequest,
} from '#/components/processing/UnconfirmedRequest'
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
 * Asks sent or refused whose own control isn't on screen: another record is open, or the field,
 * conflict or record they were about has changed. They can only be looked up or let go here.
 */
export function HiddenAsks({ prefix, send }: { prefix: string; send: Send }) {
  return useHiddenRequests(prefix).map((storeKey) => (
    <HiddenAsk key={storeKey} storeKey={storeKey} send={send} />
  ))
}

function HiddenAsk({ storeKey, send }: { storeKey: string; send: Send }) {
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
