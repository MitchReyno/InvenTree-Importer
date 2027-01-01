import { useState } from 'react'
import { useWriteGate } from '#/context'
import {
  attemptSend,
  type AgentRecipient,
  type AgentRequest,
  type AskSource,
} from './agent-requests'
import {
  confirmPending,
  holdRequest,
  pendingMessage,
  releaseRequest,
  usePendingRequest,
} from './pending-messages'

/**
 * One kept message to a session (`processing/pending-messages`): sending it, and recovering one
 * whose send went unconfirmed. The request outlives the component, so leaving the page or losing
 * the session it names never loses the way to recover it.
 */
export function useAgentRequest(
  storeKey: string,
  send: (request: AgentRequest, receiptOnly: boolean) => Promise<unknown>,
) {
  const gate = useWriteGate()
  const held = usePendingRequest(storeKey)
  const [problem, setProblem] = useState('')

  async function deliver(request: AgentRequest, sentBefore: boolean, receiptOnly: boolean) {
    setProblem('')
    holdRequest(storeKey, request, 'sending')
    const result = await attemptSend(() => send(request, receiptOnly), { sentBefore, gate })
    // One discarded while it was out stays gone.
    if (pendingMessage(storeKey).request?.key !== request.key) {
      return false
    }
    if (result.outcome === 'saved') {
      confirmPending(storeKey)
      return true
    }
    if (result.outcome === 'refused') {
      releaseRequest(storeKey)
    } else {
      holdRequest(storeKey, request, 'unconfirmed')
    }
    setProblem(result.problem ?? '')
    return false
  }

  return {
    /** The request in flight or unconfirmed; the message is locked to it until it is resolved. */
    held,
    busy: held?.state === 'sending',
    unconfirmed: held?.state === 'unconfirmed',
    /** Why the last attempt failed, where there is more to say than that it is unconfirmed. */
    problem,
    clearProblem: () => setProblem(''),

    /** Sends a new message; true once it is queued. */
    async submit(recipient: AgentRecipient, text: string, source?: AskSource) {
      if (pendingMessage(storeKey).request) {
        return false
      }
      const key = crypto.randomUUID()
      return deliver({ ...recipient, text, key, ...(source ? { source } : {}) }, false, false)
    },

    /** Repeats the unconfirmed request exactly; true once it is known to be queued. */
    async retry(receiptOnly: boolean) {
      const current = pendingMessage(storeKey).request
      if (current?.state !== 'unconfirmed') {
        return false
      }
      const { state: _state, ...request } = current
      return deliver(request, true, receiptOnly)
    },

    discard() {
      confirmPending(storeKey)
      setProblem('')
    },
  }
}
