import { useState } from 'react'
import { RefusedRequest, UnconfirmedRequest } from '#/components/processing/UnconfirmedRequest'
import { Small } from '#/components/ui'
import type { AgentRequest } from '#/processing/agent-requests'
import { useHiddenRequests, usePendingMessage } from '#/processing/pending-messages'
import { useAgentRequest } from '#/processing/useAgentRequest'

type Send = (request: AgentRequest, receiptOnly: boolean) => Promise<unknown>

/**
 * Asks whose send went unconfirmed and whose own control isn't on screen: another record is open,
 * or the field, conflict or record they were about has changed. They can only be looked up or let
 * go here.
 */
export function HiddenAsks({ prefix, send }: { prefix: string; send: Send }) {
  const hidden = useHiddenRequests(prefix)
  // One retried here stays until its result has been read.
  const [retried, setRetried] = useState<readonly string[]>([])

  return [...new Set([...hidden, ...retried])].map((storeKey) => (
    <HiddenAsk
      key={storeKey}
      storeKey={storeKey}
      send={send}
      onRetry={() => setRetried((keys) => [...new Set([...keys, storeKey])])}
      onDone={() => setRetried((keys) => keys.filter((key) => key !== storeKey))}
    />
  ))
}

function HiddenAsk({
  storeKey,
  send,
  onRetry,
  onDone,
}: {
  storeKey: string
  send: Send
  onRetry: () => void
  onDone: () => void
}) {
  const text = usePendingMessage(storeKey)
  const request = useAgentRequest(storeKey, send)
  const [queued, setQueued] = useState(false)

  async function handleRetry() {
    onRetry()
    setQueued(await request.retry(true))
  }

  function handleDiscard() {
    request.discard()
    onDone()
  }

  if (request.held) {
    return (
      <UnconfirmedRequest
        text={text}
        problem={request.problem}
        busy={request.busy}
        onRetry={() => void handleRetry()}
        onDiscard={handleDiscard}
      />
    )
  }
  if (request.problem) {
    return <RefusedRequest text={text} problem={request.problem} onDismiss={handleDiscard} />
  }

  return queued ? <Small role="status">That message was queued.</Small> : null
}
