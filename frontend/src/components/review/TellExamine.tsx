import { useEffect, useState } from 'react'
import styled from 'styled-components'
import { examineLead } from '#/processing/source'
import { recipientOf, sameRecipient, sendRequest } from '#/processing/agent-requests'
import {
  confirmPending,
  editPending,
  usePendingMessage,
  usePendingQueued,
  useShowsRequest,
} from '#/processing/pending-messages'
import { useAgentRequest } from '#/processing/useAgentRequest'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import { color, radius, space } from '#/theme/generated/tokens'
import { CHAT_CONFIRMATION } from '#/components/processing/session/SessionChatPanel'
import { UnconfirmedRequest } from '#/components/processing/UnconfirmedRequest'
import { AiMark, Button, Small } from '#/components/ui'
import { Label, TextArea } from '#/forms'
import { useReportDirty } from '#/navigation/useReportDirty'
import { useApiClients, useServerScope, useRetainedPollInterval } from '#/context'

/**
 * Review › Map's instruction to the lot-forming agent, sent as chat to the batch's Examine lead
 * session. It appears only while that session can take one: a cancelled session is restarted from
 * Processing instead. An instruction whose send went unconfirmed stays recoverable either way.
 */
export function TellExamine({
  batchId,
  archived = false,
  onDirtyChange,
}: {
  batchId: string
  /** An archived batch takes no messages, but one already sent can still be resolved. */
  archived?: boolean
  /** Reports unsent text to the navigation guard. */
  onDirtyChange?: (dirty: boolean) => void
}) {
  const { processing } = useApiClients()
  const storeKey = `${batchId}:examine-lead`
  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()
  const text = usePendingMessage(storeKey)
  const [outcome, setOutcome] = useState<string | null>(null)
  // Told from the store, whichever form sent it, then forgotten there.
  const queued = usePendingQueued(storeKey)
  if (queued && outcome === null) {
    setOutcome(CHAT_CONFIRMATION)
  }
  useEffect(() => {
    if (queued) {
      confirmPending(storeKey)
    }
  }, [queued, storeKey])
  useShowsRequest(storeKey)
  // Shares Processing's read. The send names the lead session from it and carries no revision, so
  // it waits for a read started after the last live hint.
  const snapshot = useFreshRead({
    queryKey: serverQueryKey(scope, 'processing', batchId),
    queryFn: () => processing!.read(batchId),
    enabled: Boolean(processing?.chat) && !archived,
    refetchInterval: pollInterval,
  })
  const lead = snapshot.data ? examineLead(snapshot.data) : null
  const chat = processing?.chat
  const recipient = archived ? undefined : recipientOf(lead)
  const request = useAgentRequest(storeKey, (sent, receiptOnly) =>
    sendRequest(chat!, batchId, sent, receiptOnly),
  )
  const { busy, unconfirmed, problem } = request
  // A failure keeps the form, and what was typed, after the session it names has ended.
  const visible = Boolean(chat && (recipient || request.held || problem))
  const waitReason = snapshot.settledAfterHint ? undefined : (snapshot.reason ?? 'Updating…')
  const sendReason = waitReason ?? (recipient ? undefined : 'Examine takes no messages now.')
  // Unsent text is unsaved work only while the form is shown; hiding or leaving reports clean.
  const dirty = visible && Boolean(text.trim())
  // Typing and sending report from their handlers; polling can also hide the form, with no event.
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  useReportDirty(dirty, onDirtyChange)
  if (!visible) {
    // The session may take no more, but the answer about the last message still stands.
    return outcome && <Small role="status">Your message to Examine: {outcome}</Small>
  }

  function settle(queued: boolean) {
    if (queued) {
      onDirtyChange?.(false)
    }
  }

  async function handleSend() {
    if (sendReason || !recipient || !snapshot.settledAfterHintNow()) {
      return
    }
    setOutcome(null)
    settle(await request.submit(recipient, text.trim()))
  }

  async function handleRetry() {
    const current = snapshot.settledAfterHintNow() && sameRecipient(request.held!, recipient)
    settle(await request.retry(!current))
  }

  function handleDiscard() {
    request.discard()
    onDirtyChange?.(false)
  }

  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault()
        void handleSend()
      }}
    >
      <Label>
        <AiMark size="sm">Instruction for Examine</AiMark>
        <TextArea
          value={text}
          rows={2}
          maxLength={4096}
          disabled={request.held !== null}
          onChange={(event) => {
            const next = event.target.value
            // With no session to send to, the problem keeps the form while the text is edited.
            editPending(storeKey, next, recipient ? undefined : problem)
            setOutcome(null)
            onDirtyChange?.(Boolean(next.trim()))
          }}
        />
      </Label>
      {unconfirmed ? (
        <UnconfirmedRequest
          text={text}
          problem={problem}
          onRetry={() => void handleRetry()}
          onDiscard={handleDiscard}
        />
      ) : (
        <Row>
          <Button
            type="submit"
            size="sm"
            disabled={busy || !text.trim()}
            reasonDisplay="quiet"
            disabledReason={sendReason}
          >
            Tell Examine
          </Button>
          {outcome && <Small role="status">{outcome}</Small>}
          {problem && <Small role="alert">{problem}</Small>}
        </Row>
      )}
    </Form>
  )
}

const Form = styled.form`
  display: grid;
  gap: ${space[4]};
  padding: ${space[6]};
  border-radius: ${radius.btn};
  background: ${color.surface2};
`
const Row = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`
