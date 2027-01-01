import { attemptSend, keyFor, type SendResult } from '#/processing/agent-requests'
import { useState } from 'react'
import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import type { SessionContinuationDto, SessionStateDto } from '@invimport/contracts'
import { useWriteGate, useWritesBlocked } from '#/context'
import type { WriteGate } from '#/lifecycle/write-gate'
import { SessionChat, Paragraph, Small, Button } from '#/components/ui'
import {
  editPending,
  pendingMessage,
  usePendingMessage,
  usePendingProblem,
} from '#/processing/pending-messages'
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
   * that exact message, through the lot it first went to. `receiptOnly` asks only whether it was
   * queued, where a new message couldn't be.
   */
  send: (text: string, key: string, jobId: string, receiptOnly: boolean) => Promise<{ seq: string }>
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
  /**
   * Why a new message can't be sent now, such as while the page's Processing read is pending. An
   * unconfirmed one can still be retried: that only asks whether it arrived.
   */
  sendUnavailable?: string
}

/**
 * Sends one message and keeps how it ended. `gone` is one discarded, or whose scope ended, while it
 * was out.
 */
async function deliver(
  session: PendingSendSession,
  item: Pick<PendingSend, 'text' | 'key' | 'jobId' | 'after'>,
  send: (item: Pick<PendingSend, 'text' | 'key' | 'jobId'>) => Promise<{ seq: string }>,
  refresh: Props['refresh'],
  { sentBefore, gate }: { sentBefore: boolean; gate: WriteGate | undefined },
): Promise<SendResult<{ seq: string }> | { outcome: 'gone' }> {
  const { text, key, jobId, after } = item
  startPendingSend(session, { text, key, jobId, after, status: 'sending' })
  const result = await attemptSend(() => send(item), { sentBefore, gate })
  if (!hasPendingSendKey(session.storeKey, key)) {
    return { outcome: 'gone' }
  }
  if (result.outcome === 'saved') {
    // Kept until the history reads cover the saved row, so it neither vanishes nor shows twice.
    settlePendingSend(session.storeKey, {
      text,
      key,
      jobId,
      after,
      status: 'saved',
      seq: Number(result.receipt.seq),
      savedOrder: nextHistoryOrder(),
    })
    refresh?.()
  } else if (result.outcome === 'refused') {
    dropPendingSend(session.storeKey, key)
    refresh?.()
  } else {
    settlePendingSend(session.storeKey, { text, key, jobId, after, status: 'unconfirmed' })
  }
  return result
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
}: Props) {
  const gate = useWriteGate()
  const writesBlocked = useWritesBlocked()
  const [message, setMessage] = useState('')
  // The last refusal seen here. Its box keeps it too, but this page can show another lot's or
  // session's box by then.
  const [refused, setRefused] = useState<{
    box: string
    jobId: string
    text: string
    problem: string
  } | null>(null)
  const [retryProblem, setRetryProblem] = useState('')
  const draftKey = chatDraftKey(storeKey, jobId)
  const draft = usePendingMessage(draftKey)
  const ownRefusal = usePendingProblem(draftKey)
  const elsewhere =
    refused && refused.box !== draftKey
      ? `“${refused.text}” is back in the message box of the ${refused.jobId === jobId ? 'session' : 'lot'} it went through. ${refused.problem}`
      : ''
  const refusal = ownRefusal || elsewhere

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

  const session = { storeKey, batchId, attemptId }

  const settled = (
    item: Pick<PendingSend, 'text' | 'jobId'>,
    result: Awaited<ReturnType<typeof deliver>>,
  ) => {
    setRetryProblem(result.outcome === 'unconfirmed' ? (result.problem ?? '') : '')
    if (result.outcome === 'refused') {
      // Back in its own lot's box ahead of anything typed since, where it outlives this page.
      const box = chatDraftKey(storeKey, item.jobId)
      const typed = pendingMessage(box).text
      const { problem } = result
      editPending(
        box,
        typed.trim() === '' ? item.text : `${item.text}\n\n${typed}`,
        `“${item.text}” is back in the message box. ${problem}`,
      )
      setRefused({ box, jobId: item.jobId, text: item.text, problem })
    }
    if (result.outcome === 'saved') {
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
      { text, key: keyFor({ jobId, attemptId, text }), jobId, after: newestInboxSeq },
      (item) => send(item.text, item.key, item.jobId, false),
      refresh,
      { sentBefore: false, gate },
    ).then((result) => settled({ text, jobId }, result))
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
          Sending “{pending.text}” was not confirmed. It may already be queued. {retryProblem}
          <span>
            <Button
              type="button"
              disabled={writesBlocked !== null}
              onClick={() => {
                if (writesBlocked !== null || (gate !== undefined && gate.blocked() !== null)) {
                  return
                }
                setRefused(null)
                // Where a new message couldn't go, this only asks whether the first one did.
                const receiptOnly = closed || sendUnavailable !== undefined
                void deliver(
                  session,
                  pending,
                  (item) => send(item.text, item.key, item.jobId, receiptOnly),
                  refresh,
                  { sentBefore: true, gate },
                ).then((result) => settled(pending, result))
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
      {refusal && <Small role="alert">{refusal}</Small>}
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
