import { useEffect, useState } from 'react'
import { Button, Small } from '#/components/ui'
import { sameRecipient, type AgentRecipient, type AgentRequest } from '#/processing/agent-requests'
import { confirmPending, usePendingQueued, useShowsRequest } from '#/processing/pending-messages'
import { useAgentRequest } from '#/processing/useAgentRequest'
import { RefusedRequest, UnconfirmedRequest } from './UnconfirmedRequest'

/** Asking the Examine lead session, through its chat, for a sharper photo. */
export interface SharperAsk {
  /** The lead session, while it takes messages. */
  recipient?: AgentRecipient
  /** Why asking waits, such as the read naming the lead session still landing. */
  reason?: string
  /** Whether that read is still current, asked at the press. */
  readyNow: () => boolean
  send: (request: AgentRequest, receiptOnly: boolean) => Promise<unknown>
}

/** Where a batch's sharper-photo requests are kept, by evidence version. */
export const sharperPrefix = (batchId: string) => `${batchId}:sharper:`

type Props = { storeKey: string; sharper: SharperAsk }

/** Asks for a sharper photo of the named file. */
export function SharperButton({ storeKey, sharper, name }: Props & { name: string }) {
  const request = useAgentRequest(storeKey, sharper.send)
  if (!sharper.recipient || request.unconfirmed) {
    return null
  }

  function handleAsk() {
    if (sharper.recipient && !sharper.reason && sharper.readyNow()) {
      void request.submit(
        sharper.recipient,
        `Please ask for a sharper photo of “${name}”: its markings are hard to read.`,
      )
    }
  }

  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={request.busy}
      reasonDisplay="quiet"
      disabledReason={sharper.reason}
      onClick={handleAsk}
    >
      Ask for a sharper photo
    </Button>
  )
}

/** How the photo's last request stands. */
export function SharperOutcome({ storeKey, sharper }: Props) {
  const request = useAgentRequest(storeKey, sharper.send)
  useShowsRequest(storeKey)
  const [asked, setAsked] = useState(false)
  // Told from the store, whichever view sent it, then forgotten there.
  const queued = usePendingQueued(storeKey)
  if (queued && !asked) {
    setAsked(true)
  } else if (request.held && asked) {
    // The last request's answer says nothing of this one.
    setAsked(false)
  }
  useEffect(() => {
    if (queued) {
      confirmPending(storeKey)
    }
  }, [queued, storeKey])

  if (request.unconfirmed) {
    return (
      <UnconfirmedRequest
        text={request.held!.text}
        problem={request.problem}
        onRetry={() => {
          const current = sharper.readyNow() && sameRecipient(request.held!, sharper.recipient)
          void request.retry(!current)
        }}
        onDiscard={request.discard}
      />
    )
  }
  if (request.problem) {
    return (
      <RefusedRequest
        text="Ask for a sharper photo"
        problem={request.problem}
        onDismiss={request.discard}
      />
    )
  }

  return asked && !request.busy ? (
    <Small role="status">Asked Examine for a sharper photo.</Small>
  ) : null
}
