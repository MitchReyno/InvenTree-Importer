import { useWriteGate } from '#/context'
import { isBoundaryBlock } from '#/lifecycle/write-gate'
import {
  attemptSend,
  keyFor,
  type AgentRecipient,
  type AgentRequest,
  type AskSource,
} from './agent-requests'
import {
  confirmPending,
  confirmQueued,
  holdRequest,
  pendingMessage,
  releaseRequest,
  usePendingProblem,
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
  const problem = usePendingProblem(storeKey)

  async function deliver(request: AgentRequest, sentBefore: boolean, receiptOnly: boolean) {
    holdRequest(storeKey, request, 'sending')
    const result = await attemptSend(() => send(request, receiptOnly), { sentBefore, gate })
    // One discarded while it was out stays gone.
    if (pendingMessage(storeKey).request?.key !== request.key) {
      return false
    }
    if (result.outcome === 'saved') {
      confirmQueued(storeKey)
      return true
    }
    if (result.outcome === 'refused') {
      releaseRequest(storeKey, result.problem)
    } else {
      holdRequest(storeKey, request, 'unconfirmed', result.problem)
    }
    return false
  }

  return {
    /** The request in flight or unconfirmed; the message is locked to it until it is resolved. */
    held,
    busy: held?.state === 'sending',
    unconfirmed: held?.state === 'unconfirmed',
    /** Why the last attempt failed, where there is more to say than that it is unconfirmed. */
    problem,

    /** Sends a new message; true once it is queued. */
    async submit(recipient: AgentRecipient, text: string, source?: AskSource) {
      if (pendingMessage(storeKey).request) {
        return false
      }
      const message = { ...recipient, text, ...(source ? { source } : {}) }
      return deliver({ ...message, key: keyFor(message) }, false, false)
    },

    /** Repeats the unconfirmed request exactly; true once it is known to be queued. */
    async retry(receiptOnly: boolean) {
      const current = pendingMessage(storeKey).request
      // One from before a restore or update can't be repeated; it can only be copied or let go.
      if (current?.state !== 'unconfirmed' || (gate && isBoundaryBlock(gate.blocked()))) {
        return false
      }
      const { state: _state, ...request } = current
      return deliver(request, true, receiptOnly)
    },

    discard() {
      confirmPending(storeKey)
    },
  }
}
