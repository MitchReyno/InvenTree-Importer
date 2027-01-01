import { useState } from 'react'
import { RefusedRequest, UnconfirmedRequest } from '#/components/processing/UnconfirmedRequest'
import { Small } from '#/components/ui'
import type { AgentRequest } from '#/processing/agent-requests'
import { useHiddenRequests, usePendingMessage } from '#/processing/pending-messages'
import { useAgentRequest } from '#/processing/useAgentRequest'

type Send = (request: AgentRequest, receiptOnly: boolean) => Promise<unknown>

/**
 * Asks sent or refused whose own control isn't on screen: another record is open, or the field,
 * conflict or record they were about has changed. They can only be looked up or let go here.
 */
export function HiddenAsks({ prefix, send }: { prefix: string; send: Send }) {
  const hidden = useHiddenRequests(prefix)
  const [queued, setQueued] = useState(false)

  return (
    <>
      {hidden.map((storeKey) => (
        <HiddenAsk key={storeKey} storeKey={storeKey} send={send} onLookedUp={setQueued} />
      ))}
      {queued && <Small role="status">That message was queued.</Small>}
    </>
  )
}

function HiddenAsk({
  storeKey,
  send,
  onLookedUp,
}: {
  storeKey: string
  send: Send
  /** Told whether a lookup found the message, since finding it takes this row away. */
  onLookedUp: (queued: boolean) => void
}) {
  const text = usePendingMessage(storeKey)
  const request = useAgentRequest(storeKey, send)

  async function handleRetry() {
    onLookedUp(false)
    onLookedUp(await request.retry(true))
  }

  if (request.busy) {
    return <Small role="status">Waiting to hear whether “{text}” was queued…</Small>
  }
  if (request.unconfirmed) {
    return (
      <UnconfirmedRequest
        text={text}
        problem={request.problem}
        onRetry={() => void handleRetry()}
        onDiscard={request.discard}
      />
    )
  }

  return <RefusedRequest text={text} problem={request.problem} onDismiss={request.discard} />
}
