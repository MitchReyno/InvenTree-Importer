import { QueuedRequest } from '#/components/processing/UnconfirmedRequest'
import { attemptSend, keyFor, type SendResult } from '#/processing/agent-requests'
import { useState } from 'react'
import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import type { SessionContinuationDto, SessionStateDto } from '@invimport/contracts'
import { useWriteGate, useWritesBlocked } from '#/context'
import type { WriteGate } from '#/lifecycle/write-gate'
import { SessionChat, Paragraph, Small, Button } from '#/components/ui'
import {
  confirmPending,
  editPending,
  noteQueued,
  pendingMessage,
  usePendingMessage,
  usePendingProblem,
  usePendingQueued,
  useWrittenFor,
} from '#/processing/pending-messages'
import {
  continuationEnded,
  continuationNeedsSaying,
  continuationNote,
} from '#/processing/continuation'
import {
  chatDraftKey,
  dropPendingSend,
  recoveredKey,
  hasPendingSendKey,
  nextHistoryOrder,
  settlePendingSend,
  startPendingSend,
  unsettledSends,
  UNPINNED_SESSION,
  useUnsettledSends,
  type PendingSend,
  type PendingSendSession,
  type UnsettledSend,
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
  /** The session a new message names, or `UNPINNED_SESSION` before a read has given it. */
  attemptId: string
  /** Whether the lot has moved on from this session, which then takes nothing more. */
  past?: boolean
  /** Whether no verified Processing read has said yet if the named session is the lot's own. */
  unverified?: boolean
  /** The session on screen, for a draft typed before `attemptId` is known. */
  shownAttemptId?: string
  /**
   * Queues one message to the given session through the given lot; the same key is reused only to
   * retry that exact message. `receiptOnly` asks only whether it was queued, where a new message
   * couldn't be.
   */
  send: (
    text: string,
    key: string,
    jobId: string,
    receiptOnly: boolean,
    attemptId: string,
  ) => Promise<{ seq: string }>
  /** Whether the read behind `sendUnavailable` is still current, asked at the press. */
  readyNow?: () => boolean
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
 * Sends one message and keeps how it ended; the caller drops a refused one once its text is
 * kept elsewhere, so a drawer held open for it never sees neither. `gone` is one discarded, or whose scope ended, while it
 * was out.
 */
async function deliver(
  session: PendingSendSession,
  item: Pick<PendingSend, 'text' | 'key' | 'jobId' | 'after'>,
  send: () => Promise<{ seq: string }>,
  refresh: Props['refresh'],
  {
    sentBefore,
    gate,
    recoveredAt,
  }: { sentBefore: boolean; gate: WriteGate | undefined; recoveredAt: string },
): Promise<SendResult<{ seq: string }> | { outcome: 'gone' }> {
  const { text, key, jobId, after } = item
  startPendingSend(session, { text, key, jobId, after, status: 'sending' })
  const result = await attemptSend(send, { sentBefore, gate })
  if (!hasPendingSendKey(session.storeKey, key)) {
    return { outcome: 'gone' }
  }
  if (result.outcome === 'saved') {
    if (sentBefore) {
      // Told where Retry was pressed, which can be another lot of the group.
      noteQueued(recoveredAt, text)
    }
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
  past = false,
  unverified = false,
  shownAttemptId,
  sendUnavailable,
  readyNow = () => true,
}: Props) {
  const gate = useWriteGate()
  const writesBlocked = useWritesBlocked()
  const [message, setMessage] = useState('')
  // Kept outside this box, which another view's can replace before the answer comes.
  const recoveredAt = recoveredKey(storeKey, jobId)
  const recovered = usePendingQueued(recoveredAt)
  // The last refusal seen here of a message sent through another lot, whose box has it back.
  const [refused, setRefused] = useState<{
    jobId: string
    text: string
    problem: string
  } | null>(null)
  const [retryProblem, setRetryProblem] = useState({ key: '', problem: '' })
  const draftKey = chatDraftKey(storeKey, jobId)
  const target = attemptId === UNPINNED_SESSION ? undefined : attemptId
  const kept = usePendingMessage(draftKey)
  const writtenFor = useWrittenFor(draftKey)
  const foreign = kept.trim() !== '' && target !== undefined && writtenFor !== target
  // What is on screen is what the operator answers, even if the lot has moved on since.
  const onScreen = shownAttemptId ?? target ?? null
  const newerUnseen = target !== undefined && onScreen !== target
  // Nothing new goes to a session that isn't on screen until the operator says so here.
  const [confirmedFor, setConfirmedFor] = useState<string | null>(null)
  const unseen = newerUnseen && confirmedFor !== target
  // A past session's box shows only what was written for it, as does one not yet known to be
  // current. Typing there would replace the draft it hides.
  const hidden = foreign && (past || unverified)
  const draft = hidden ? '' : kept
  const keptProblem = usePendingProblem(draftKey)
  const ownRefusal = draft ? keptProblem : ''
  const elsewhere =
    refused && refused.jobId !== jobId
      ? `“${refused.text}” is back in the message box of the lot it went through. ${refused.problem}`
      : ''
  const refusal = ownRefusal || elsewhere

  // A draft keeps the session it was first typed for; only the operator gives it another.
  const misaddressed = !past && (foreign || (unseen && kept.trim() !== ''))

  const setDraft = (text: string) => {
    const before = pendingMessage(draftKey)
    const first = before.text.trim() === '' || before.writtenFor === undefined
    editPending(draftKey, text, undefined, first ? onScreen : before.writtenFor)
  }

  // Only an unconfirmed send needs the box's attention; the history shows the rest.
  const held = useUnsettledSends(storeKey, jobId)
  const unsettled = held.filter((send) => send.status !== 'refused')
  const returned = held.filter((send) => send.status === 'refused')
  const unconfirmed = unsettled.filter((send) => send.status === 'unconfirmed')
  // A cancelled session takes no messages, and one kept as history reads nothing sent to it.
  const cancelled = state === 'cancelled' || continuation?.stopped === 'cancelled'
  const ended = cancelled || past || continuationEnded(continuation)
  const closed = ended || hidden
  const closedReason = !ended
    ? 'This lot has a draft for another session, so this box waits for Processing to load.'
    : cancelled
      ? 'This session was cancelled, so it can’t take messages.'
      : 'This session is kept as history, so it can’t take messages.'
  const next = nextStep(state, continuation, lotLabel)
  const tooLong = draft.length > MAX_MESSAGE
  const sendBlocked =
    writesBlocked !== null || sendUnavailable !== undefined || tooLong || misaddressed

  const session = { storeKey, batchId, attemptId }

  const settled = (
    item: Pick<PendingSend, 'text' | 'key' | 'jobId' | 'after'>,
    to: PendingSendSession,
    result: Awaited<ReturnType<typeof deliver>>,
    { retried = false } = {},
  ) => {
    setRetryProblem({
      key: item.key,
      problem: result.outcome === 'unconfirmed' ? (result.problem ?? '') : '',
    })
    if (result.outcome === 'refused') {
      const { problem } = result
      const box = chatDraftKey(storeKey, item.jobId)
      const typed = pendingMessage(box)
      const own = typed.text.trim() === '' || typed.writtenFor === to.attemptId
      if (!own) {
        // What is in the box is for another session, so this stays apart from it.
        startPendingSend(to, { ...item, status: 'refused', problem })
        return
      }
      // Back in its own lot's box ahead of anything typed since, where it outlives this page.
      editPending(
        box,
        typed.text.trim() === '' ? item.text : `${item.text}\n\n${typed.text}`,
        `“${item.text}” is back in the message box. ${problem}`,
        to.attemptId,
      )
      dropPendingSend(to.storeKey, item.key)
      setRefused({ jobId: item.jobId, text: item.text, problem })
    }
    if (result.outcome === 'saved' && !retried) {
      setMessage(CHAT_CONFIRMATION)
    }
  }

  const submit = (text: string): boolean => {
    if (
      closed ||
      sendBlocked ||
      !readyNow() ||
      unsettledSends(storeKey, jobId).some((send) => send.status !== 'refused') ||
      (gate !== undefined && gate.blocked() !== null)
    ) {
      return false
    }
    setMessage('')
    setConfirmedFor(null)
    confirmPending(recoveredAt)
    setRefused(null)
    const item = { text, key: keyFor({ jobId, attemptId, text }), jobId, after: newestInboxSeq }
    void deliver(session, item, () => send(text, item.key, jobId, false, attemptId), refresh, {
      sentBefore: false,
      gate,
      recoveredAt,
    }).then((result) => settled(item, session, result))
    return true
  }

  const retry = (item: UnsettledSend) => {
    if (writesBlocked !== null || (gate !== undefined && gate.blocked() !== null)) {
      return
    }
    setRefused(null)
    // Where a new message couldn't go, this only asks whether the first one did.
    const receiptOnly =
      closed ||
      sendUnavailable !== undefined ||
      item.session.attemptId !== target ||
      newerUnseen ||
      !readyNow()
    void deliver(
      item.session,
      item,
      () => send(item.text, item.key, item.jobId, receiptOnly, item.session.attemptId),
      refresh,
      { sentBefore: true, gate, recoveredAt },
    ).then((result) => settled(item, item.session, result, { retried: true }))
  }

  /** Puts a refused message ahead of the draft, both for the session on screen. */
  const addReturned = (item: UnsettledSend) => {
    const typed = pendingMessage(draftKey).text
    editPending(
      draftKey,
      typed.trim() === '' ? item.text : `${item.text}\n\n${typed}`,
      undefined,
      onScreen,
    )
    dropPendingSend(item.session.storeKey, item.key)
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
                disabled={freshDisabled || unsettled.length > 0}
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
      {unconfirmed.map((item) => (
        <Unconfirmed role="alert" key={item.key}>
          Sending “{item.text}”{' '}
          {item.session.attemptId !== onScreen && 'to another session of this lot '}
          was not confirmed. It may already be queued.{' '}
          {retryProblem.key === item.key && retryProblem.problem}
          <span>
            <Button type="button" disabled={writesBlocked !== null} onClick={() => retry(item)}>
              Retry this message
            </Button>{' '}
            <Button type="button" onClick={() => dropPendingSend(item.session.storeKey, item.key)}>
              Discard
            </Button>
          </span>
        </Unconfirmed>
      ))}
      {returned.map((item) => (
        <Unconfirmed role="alert" key={item.key}>
          “{item.text}” {item.session.attemptId !== onScreen && 'to another session of this lot '}
          wasn’t queued. {item.problem}
          <span>
            {target !== undefined && !closed && item.jobId === jobId && (
              <>
                <Button
                  type="button"
                  disabled={kept.trim() !== '' && writtenFor !== onScreen}
                  onClick={() => addReturned(item)}
                >
                  Put it in the message box
                </Button>{' '}
              </>
            )}
            <Button type="button" onClick={() => dropPendingSend(item.session.storeKey, item.key)}>
              Discard
            </Button>
          </span>
        </Unconfirmed>
      ))}
      {refusal && <Small role="alert">{refusal}</Small>}
      <SessionChat
        messages={[]}
        draft={draft}
        onDraftChange={setDraft}
        onSend={closed ? () => {} : submit}
        closedReason={closed ? closedReason : undefined}
        sendDisabled={closed || sendBlocked || unsettled.length > 0}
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
      {misaddressed && !closed && !sendUnavailable && (
        <Paragraph>
          {newerUnseen
            ? `This lot has a newer session, which isn’t shown here yet. This draft ${foreign ? 'isn’t' : 'is'} for it.`
            : 'This draft was written for another session of this lot.'}{' '}
          <Button
            type="button"
            onClick={() => {
              setConfirmedFor(target ?? null)
              editPending(draftKey, draft, undefined, target)
            }}
          >
            {newerUnseen ? 'Use it for the newer session' : 'Use it for this session'}
          </Button>
        </Paragraph>
      )}
      {!closed && unconfirmed.length > 0 && (
        <Small>Retry or discard the unconfirmed message before sending another.</Small>
      )}
      {!closed && tooLong && <Small>Shorten this to {MAX_MESSAGE} characters to send it.</Small>}
      {!cancelled && sendUnavailable && <Small>{sendUnavailable}</Small>}
      {recovered && (
        <QueuedRequest text={recovered} onDismiss={() => confirmPending(recoveredAt)} />
      )}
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
