import { refusedForAccess } from '#/operator/command-failure'
import { useState } from 'react'
import styled from 'styled-components'
import { IntakeRequestError } from '@invimport/contracts/client'
import { space } from '#/theme/generated/tokens'
import type { SessionContinuationDto, SessionStateDto } from '@invimport/contracts'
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
  continuationEnded,
  continuationNeedsSaying,
  continuationNote,
} from '#/processing/continuation'
import {
  chatDraftKey,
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
  /** The lot the session is open through, which new messages go to. */
  jobId: string
  state: SessionStateDto
  /** How the session continues, from the latest read; the line above the box says it. */
  continuation?: SessionContinuationDto
  /** A lot's label, so advice to message another lot can name it. */
  lotLabel?: (lotId: string) => string | undefined
  /** Whether the session has other lots, whose messages Start fresh on this one leaves. */
  grouped?: boolean
  /** The session every send names; `send` must name the same one. */
  attemptId: string
  /**
   * Queues one message to `attemptId` through the given lot; the same key is reused only to retry
   * that exact message, through the lot it first went to.
   */
  send: (text: string, key: string, jobId: string) => Promise<{ seq: string }>
  /** Reads the history again, once the receipt is recorded, so that read counts as after it. */
  refresh?: () => void
  /** The newest inbox row of `jobId` the history shows, so the message is recognised once it arrives. */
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

/** `unconfirmed` also covers a send discarded or fenced off by a history boundary meanwhile. */
async function deliver(
  session: PendingSendSession,
  item: Pick<PendingSend, 'text' | 'key' | 'jobId' | 'after'>,
  send: Props['send'],
  refresh: Props['refresh'],
  gate: WriteGate | undefined,
  onPreDispatchRefusal?: (text: string) => boolean,
): Promise<'saved' | 'refused' | 'unconfirmed'> {
  const { text, key, jobId, after } = item
  const dispatchedGen = gate?.generation()
  startPendingSend(session, { text, key, jobId, after, status: 'sending' })
  try {
    const receipt = await send(text, key, jobId)
    if (!hasPendingSendKey(session.storeKey, key)) {
      return 'unconfirmed'
    }
    // A boundary may begin after the transport fence while the response decodes; never mark the
    // earlier history's send saved or trigger a post-boundary refresh from it.
    if (
      gate !== undefined &&
      (gate.generation() !== dispatchedGen || isBoundaryBlock(gate.blocked()))
    ) {
      settlePendingSend(session.storeKey, { text, key, jobId, after, status: 'unconfirmed' })
      return 'unconfirmed'
    }
    // Kept until the history reads cover the saved row, so it neither vanishes nor shows twice.
    settlePendingSend(session.storeKey, {
      text,
      key,
      jobId,
      after,
      status: 'saved',
      seq: Number(receipt.seq),
      savedOrder: nextHistoryOrder(),
    })
    refresh?.()
    return 'saved'
  } catch (error) {
    if (!hasPendingSendKey(session.storeKey, key)) {
      return 'unconfirmed'
    }
    // TODO(#464): accept a dispatched refusal only if no history boundary began meanwhile.
    // TODO(#1729): any other definite refusal, such as an archived batch, shows as unconfirmed.
    if (notReading(error)) {
      dropPendingSend(session.storeKey, key)
      refresh?.()
      return 'refused'
    }
    if (
      onPreDispatchRefusal !== undefined &&
      (refusedForAccess(error) ||
        (error instanceof WritesBlocked &&
          !(error instanceof HistoryChanged && error.dispatched))) &&
      onPreDispatchRefusal(text)
    ) {
      dropPendingSend(session.storeKey, key)
      return 'unconfirmed'
    }
    settlePendingSend(session.storeKey, { text, key, jobId, after, status: 'unconfirmed' })
    return 'unconfirmed'
  }
}

/**
 * What a send confirms: only that it is queued. What happens next is the line above the box, from
 * the latest read, so it changes when a pause or Resume lands.
 */
export const CHAT_CONFIRMATION = 'Queued.'

/** The contract's limit (`SessionInboxSubmission`); a refused message put back can pass it. */
const MAX_MESSAGE = 4096

/**
 * The line above the message box: how the session continues now, and whether Start fresh goes
 * with it. Absent where nothing needs saying.
 */
export function nextStep(
  state: SessionStateDto,
  continuation: SessionContinuationDto | undefined,
  lotLabel?: (lotId: string) => string | undefined,
): { text: string; fresh: boolean } | undefined {
  if (!continuationNeedsSaying(continuation, state)) {
    return undefined
  }
  const text = continuationNote(continuation, lotLabel)
  if (text === null) {
    return undefined
  }
  // Start fresh replaces a stopped session, and an interrupted one a message would also resume,
  // which notices still settling will resume by themselves.
  const settling =
    continuation.action === 'queued' &&
    continuation.waits_for?.every((wait) => wait === 'notices_settling') === true
  const interrupted = state === 'interrupted' && (continuation.action === 'message' || settling)
  const fresh = continuation.action === 'fresh' || (interrupted && !continuation.lot)
  return { text: interrupted ? `This session was interrupted. ${text}` : text, fresh }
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
  continuation,
  lotLabel,
  grouped = false,
  send,
  refresh,
  newestInboxSeq = 0,
  startFresh,
  freshDisabled,
  freshReason,
  label = 'Message this session',
  attemptId,
  sendUnavailable,
  retryUnavailable,
}: Props) {
  const gate = useWriteGate()
  const writesBlocked = useWritesBlocked()
  const [message, setMessage] = useState('')
  const [refused, setRefused] = useState<Pick<PendingSend, 'text' | 'jobId'> | null>(null)
  const draftKey = chatDraftKey(storeKey, jobId)
  const draft = usePendingMessage(draftKey)

  const setDraft = (text: string) => editPending(draftKey, text)

  // Only an unconfirmed send needs the box's attention; the history shows the rest.
  const pending = usePendingSends(storeKey).find((send) => send.status === 'unconfirmed')
  // A cancelled session takes no messages, and one kept as history reads nothing sent to it.
  const cancelled = state === 'cancelled' || continuation?.stopped === 'cancelled'
  const closed = cancelled || continuationEnded(continuation)
  const closedReason = cancelled
    ? 'This session was cancelled, so it can’t take messages.'
    : 'This session is kept as history, so it can’t take messages.'
  const next = nextStep(state, continuation, lotLabel)
  const tooLong = draft.length > MAX_MESSAGE
  const sendBlocked = writesBlocked !== null || sendUnavailable !== undefined || tooLong

  const retryBlocked = writesBlocked !== null || retryUnavailable !== undefined

  const session = { storeKey, batchId, attemptId }

  const settled = (
    item: Pick<PendingSend, 'text' | 'jobId'>,
    outcome: Awaited<ReturnType<typeof deliver>>,
  ) => {
    if (outcome === 'refused') {
      setRefused(item)
      // Back in its own lot's box ahead of anything typed since, where it outlives this page.
      const box = chatDraftKey(storeKey, item.jobId)
      const typed = pendingMessage(box).text
      editPending(box, typed.trim() === '' ? item.text : `${item.text}\n\n${typed}`)
    }
    if (outcome === 'saved') {
      setMessage(CHAT_CONFIRMATION)
    }
  }

  const submit = (text: string): boolean => {
    if (
      closed ||
      sendBlocked ||
      hasPendingSend(storeKey) ||
      (gate !== undefined && gate.blocked() !== null)
    ) {
      return false
    }
    setMessage('')
    setRefused(null)
    void deliver(
      session,
      { text, key: crypto.randomUUID(), jobId, after: newestInboxSeq },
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
    ).then((outcome) => settled({ text, jobId }, outcome))
    return true
  }

  return (
    <Panel>
      {next && (
        <Paragraph>
          {next.text}
          {next.fresh && (
            <>
              {' '}
              History is kept, and messages {grouped && 'sent through this lot '}that this session
              wasn’t given move to the new one.{' '}
              <Button
                type="button"
                onClick={startFresh}
                disabled={freshDisabled || hasPendingSend(storeKey)}
                disabledReason={freshReason}
              >
                Start a fresh session
              </Button>
            </>
          )}
        </Paragraph>
      )}
      {/* A retry repeats the saved request, so it recovers the receipt or learns the message
          wasn't sent even where a new one can't go: after the lot moved on, or a cancel. */}
      {pending?.status === 'unconfirmed' && (
        <Unconfirmed role="alert">
          Sending “{pending.text}” was not confirmed. It may already be queued.
          <span>
            <Button
              type="button"
              disabled={retryBlocked}
              disabledReason={retryUnavailable}
              onClick={() => {
                if (retryBlocked || (gate !== undefined && gate.blocked() !== null)) {
                  return
                }
                setRefused(null)
                void deliver(session, pending, send, refresh, gate).then((outcome) =>
                  settled(pending, outcome),
                )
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
      {refused !== null && (
        <Small role="alert">
          “{refused.text}” wasn’t sent: this session isn’t reading{' '}
          {refused.jobId === jobId
            ? 'this lot’s messages'
            : 'messages from the lot it went through'}{' '}
          now.
        </Small>
      )}
      <SessionChat
        messages={[]}
        draft={draft}
        onDraftChange={setDraft}
        onSend={closed ? () => {} : submit}
        closedReason={closed ? closedReason : undefined}
        sendDisabled={closed || sendBlocked || hasPendingSend(storeKey)}
        label={label}
        showLog={false}
        maxLength={MAX_MESSAGE}
      />
      {closed && draft.trim() !== '' && (
        <Paragraph>
          <Button type="button" variant="ghost" onClick={() => setDraft('')}>
            Discard draft
          </Button>
        </Paragraph>
      )}
      {!closed && pending?.status === 'unconfirmed' && (
        <Small>Retry or discard the unconfirmed message before sending another.</Small>
      )}
      {!closed && tooLong && <Small>Shorten this to {MAX_MESSAGE} characters to send it.</Small>}
      {!cancelled && sendUnavailable && <Small>{sendUnavailable}</Small>}
      {!closed && message && <Small role="status">{message}</Small>}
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
