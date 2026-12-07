import { useState } from 'react'
import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import type { SessionStateDto } from '@invimport/contracts'
import { useWriteGate, useWritesBlocked } from '#/context'
import {
  HistoryChanged,
  WritesBlocked,
  isBoundaryBlock,
  type WriteGate,
} from '#/lifecycle/write-gate'
import { SessionChat, Paragraph, Small, Button } from '#/components/ui'
import { editPending, pendingMessage, usePendingMessage } from '#/processing/pending-messages'
import {
  dropPendingSend,
  hasPendingSend,
  hasPendingSendKey,
  nextHistoryOrder,
  settlePendingSend,
  startPendingSend,
  usePendingSends,
  type PendingSend,
  type PendingSendSession,
} from '#/processing/pending-sends'

interface Props {
  /** Identifies the session, so a send in flight or unconfirmed survives leaving and returning. */
  storeKey: string
  batchId: string
  jobId: string
  state: SessionStateDto
  /** Queues one message; the same key is reused only to retry that exact message. */
  send: (text: string, key: string) => Promise<{ seq: string }>
  /** Reads the history again, once the receipt is recorded, so that read counts as after it. */
  refresh?: () => void
  /** The newest inbox row the history shows, so the message is recognised once it arrives. */
  newestInboxSeq?: number
  freshDisabled?: boolean
  /** Why Start fresh would be refused now; the button is disabled and says so. */
  freshReason?: string
  startFresh: () => void
  /** The message box's label; the session page names its step. */
  label?: string
  /** Why a message can't be sent now, such as while the page's Processing read is pending. */
  sendUnavailable?: string
}

async function deliver(
  session: PendingSendSession,
  item: Pick<PendingSend, 'text' | 'key' | 'after'>,
  send: Props['send'],
  refresh: Props['refresh'],
  gate: WriteGate | undefined,
  onPreDispatchRefusal?: (text: string) => boolean,
): Promise<boolean> {
  const { text, key, after } = item
  const dispatchedGen = gate?.generation()
  startPendingSend(session, { text, key, after, status: 'sending' })
  try {
    const receipt = await send(text, key)
    if (!hasPendingSendKey(session.storeKey, key)) {
      return false
    }
    // A boundary may begin after the transport fence while the response decodes; never mark the
    // earlier history's send saved or trigger a post-boundary refresh from it.
    if (
      gate !== undefined &&
      (gate.generation() !== dispatchedGen || isBoundaryBlock(gate.blocked()))
    ) {
      settlePendingSend(session.storeKey, { text, key, after, status: 'unconfirmed' })
      return false
    }
    // Kept until the history reads cover the saved row, so it neither vanishes nor shows twice.
    settlePendingSend(session.storeKey, {
      text,
      key,
      after,
      status: 'saved',
      seq: Number(receipt.seq),
      savedOrder: nextHistoryOrder(),
    })
    refresh?.()
    return true
  } catch (error) {
    if (!hasPendingSendKey(session.storeKey, key)) {
      return false
    }
    if (
      onPreDispatchRefusal !== undefined &&
      error instanceof WritesBlocked &&
      !(error instanceof HistoryChanged && error.dispatched) &&
      onPreDispatchRefusal(text)
    ) {
      dropPendingSend(session.storeKey, key)
      return false
    }
    settlePendingSend(session.storeKey, { text, key, after, status: 'unconfirmed' })
    return false
  }
}

const confirmation: Partial<Record<SessionStateDto, string>> = {
  running: 'Queued. The agent receives it during this turn.',
  failed: 'Queued. This session stopped with an error, so start a fresh session to continue.',
  resume_unavailable:
    'Queued. This session cannot be resumed, so start a fresh session to continue.',
  waiting_for_login: 'Queued. Sign the agent in again, then start a fresh session to continue.',
}

/** What a queued message means for a session in this state. */
export function chatConfirmation(state: SessionStateDto) {
  return confirmation[state] ?? 'Queued. The session resumes to answer.'
}

/**
 * The message box under a session's history: `ui/SessionChat`'s composer, with the send kept
 * until it is confirmed; the history shows the message itself, "Sending…" until then. Chat queues in every session state; a cancelled session offers a
 * fresh one instead.
 */
export function SessionChatPanel({
  storeKey,
  batchId,
  jobId,
  state,
  send,
  refresh,
  newestInboxSeq = 0,
  startFresh,
  freshDisabled,
  freshReason,
  label = 'Message this session',
  sendUnavailable,
}: Props) {
  const gate = useWriteGate()
  const writesBlocked = useWritesBlocked()
  const [message, setMessage] = useState('')
  const draftKey = `draft:${storeKey}`
  const draft = usePendingMessage(draftKey)

  const setDraft = (text: string) => editPending(draftKey, text)

  // Only an unconfirmed send needs the box's attention; the history shows the rest.
  const pending = usePendingSends(storeKey).find((send) => send.status === 'unconfirmed')
  const cancelled = state === 'cancelled'
  const sendBlocked = writesBlocked !== null || sendUnavailable !== undefined

  const confirmed = () => setMessage(chatConfirmation(state))

  const session = { storeKey, batchId, jobId }

  const submit = (text: string): boolean => {
    if (
      cancelled ||
      sendBlocked ||
      hasPendingSend(storeKey) ||
      (gate !== undefined && gate.blocked() !== null)
    ) {
      return false
    }
    setMessage('')
    void deliver(
      session,
      { text, key: crypto.randomUUID(), after: newestInboxSeq },
      send,
      refresh,
      gate,
      (rejected) => {
        if (pendingMessage(draftKey).text.trim() !== '') {
          return false
        }
        editPending(draftKey, rejected)
        return true
      },
    ).then((ok) => ok && confirmed())
    return true
  }

  return (
    <Panel>
      {cancelled ? (
        <Paragraph>
          This session was cancelled.{' '}
          <Button
            type="button"
            onClick={startFresh}
            disabled={freshDisabled}
            disabledReason={freshReason}
          >
            Start a fresh session
          </Button>
        </Paragraph>
      ) : (
        ['resume_unavailable', 'failed', 'interrupted', 'waiting_for_login'].includes(state) && (
          <Paragraph>
            This session needs a fresh conversation. History and queued messages will be kept.{' '}
            <Button
              type="button"
              onClick={startFresh}
              disabled={freshDisabled || hasPendingSend(storeKey)}
              disabledReason={freshReason}
            >
              Start a fresh session
            </Button>
          </Paragraph>
        )
      )}
      {!cancelled && pending?.status === 'unconfirmed' && (
        <Unconfirmed role="alert">
          Sending “{pending.text}” was not confirmed. It may already be queued.
          <span>
            <Button
              type="button"
              disabled={sendBlocked}
              onClick={() => {
                if (sendBlocked || (gate !== undefined && gate.blocked() !== null)) {
                  return
                }
                void deliver(session, pending, send, refresh, gate).then((ok) => ok && confirmed())
              }}
            >
              Retry this message
            </Button>{' '}
            <Button type="button" onClick={() => dropPendingSend(storeKey, pending.key)}>
              Discard
            </Button>
          </span>
        </Unconfirmed>
      )}
      <SessionChat
        messages={[]}
        draft={draft}
        onDraftChange={setDraft}
        onSend={cancelled ? () => {} : submit}
        disabled={cancelled}
        sendDisabled={cancelled || sendBlocked || hasPendingSend(storeKey)}
        label={label}
        showLog={false}
        maxLength={4096}
      />
      {cancelled && draft.trim() !== '' && (
        <Paragraph>
          <Button type="button" variant="ghost" onClick={() => setDraft('')}>
            Discard draft
          </Button>
        </Paragraph>
      )}
      {!cancelled && pending?.status === 'unconfirmed' && (
        <Small>Retry or discard the unconfirmed message before sending another.</Small>
      )}
      {!cancelled && sendUnavailable && <Small>{sendUnavailable}</Small>}
      {!cancelled && message && <Small role="status">{message}</Small>}
    </Panel>
  )
}

const Panel = styled.div`
  display: grid;
  gap: ${space[3]};
`

const Unconfirmed = styled.div`
  display: grid;
  gap: ${space[3]};
`
