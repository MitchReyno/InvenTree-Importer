import { useState } from 'react'
import { IntakeRequestError } from '@invimport/contracts/client'
import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import type { SessionStateDto } from '@invimport/contracts'
import { SessionChat, Paragraph, Small, Button } from '#/components/ui'
import {
  dropPendingSend,
  hasPendingSend,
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
  /** The session every send names; `send` must name the same one. */
  attemptId: string
  state: SessionStateDto
  /** Queues one message to `attemptId`; the same key is reused only to retry that exact message. */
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
  /** Why a new message can't be sent now, such as while the page's Processing read is pending. */
  sendUnavailable?: string
  /**
   * Why an unconfirmed message can't be retried now: only a wait for a read or an archived batch.
   * A retry repeats its saved request, so a session that no longer reads the lot doesn't stop it.
   */
  retryUnavailable?: string
}

/** The session said it isn't reading the lot's messages now, so nothing was queued. */
const notReading = (error: unknown) =>
  error instanceof IntakeRequestError && error.code === 'session_not_reading'

async function deliver(
  session: PendingSendSession,
  item: Pick<PendingSend, 'text' | 'key' | 'after'>,
  send: Props['send'],
  refresh: Props['refresh'],
): Promise<'saved' | 'refused' | 'unconfirmed'> {
  const { text, key, after } = item
  startPendingSend(session, { text, key, after, status: 'sending' })
  try {
    const receipt = await send(text, key)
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
    return 'saved'
  } catch (error) {
    if (notReading(error)) {
      dropPendingSend(session.storeKey, key)
      refresh?.()
      return 'refused'
    }
    settlePendingSend(session.storeKey, { text, key, after, status: 'unconfirmed' })
    return 'unconfirmed'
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
  attemptId,
  state,
  send,
  refresh,
  newestInboxSeq = 0,
  startFresh,
  freshDisabled,
  freshReason,
  label = 'Message this session',
  sendUnavailable,
  retryUnavailable,
}: Props) {
  const [message, setMessage] = useState('')
  const [refused, setRefused] = useState<string | null>(null)
  // Only an unconfirmed send needs the box's attention; the history shows the rest.
  const pending = usePendingSends(storeKey).find((send) => send.status === 'unconfirmed')
  const session = { storeKey, batchId, jobId, attemptId }

  const settled = (text: string, outcome: Awaited<ReturnType<typeof deliver>>) => {
    setRefused(outcome === 'refused' ? text : null)
    if (outcome === 'saved') {
      setMessage(chatConfirmation(state))
    }
  }

  // Retrying repeats the saved request, so it recovers the receipt or learns the message wasn't
  // sent, even where a new message can't go: after the lot moved on, or the session was cancelled.
  const unconfirmed = pending?.status === 'unconfirmed' && (
    <Unconfirmed role="alert">
      Sending “{pending.text}” was not confirmed. It may already be queued.
      <span>
        <Button
          type="button"
          disabled={retryUnavailable !== undefined}
          disabledReason={retryUnavailable}
          onClick={() =>
            void deliver(session, pending, send, refresh).then((outcome) =>
              settled(pending.text, outcome),
            )
          }
        >
          Retry this message
        </Button>{' '}
        <Button type="button" onClick={() => dropPendingSend(storeKey, pending.key)}>
          Discard
        </Button>
      </span>
    </Unconfirmed>
  )
  const refusal = refused !== null && (
    <Small role="alert">
      “{refused}” wasn’t sent: this session isn’t reading this lot’s messages now.
    </Small>
  )

  if (state === 'cancelled') {
    return (
      <Panel>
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
        {unconfirmed}
        {refusal}
        <SessionChat messages={[]} onSend={() => {}} label={label} showLog={false} disabled />
      </Panel>
    )
  }

  const submit = (text: string) => {
    if (hasPendingSend(storeKey) || sendUnavailable) {
      return
    }
    setMessage('')
    void deliver(
      session,
      { text, key: crypto.randomUUID(), after: newestInboxSeq },
      send,
      refresh,
    ).then((outcome) => settled(text, outcome))
  }

  return (
    <Panel>
      {['resume_unavailable', 'failed', 'interrupted', 'waiting_for_login'].includes(state) && (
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
      )}
      {unconfirmed}
      <SessionChat
        messages={[]}
        onSend={submit}
        sendDisabled={hasPendingSend(storeKey) || sendUnavailable !== undefined}
        label={label}
        showLog={false}
        maxLength={4096}
      />
      {pending?.status === 'unconfirmed' && (
        <Small>Retry or discard the unconfirmed message before sending another.</Small>
      )}
      {refusal}
      {sendUnavailable && <Small>{sendUnavailable}</Small>}
      {message && <Small role="status">{message}</Small>}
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
