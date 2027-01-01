import { QueuedRequest } from '#/components/processing/UnconfirmedRequest'
import { attemptSend, keyFor, type SendResult } from '#/processing/agent-requests'
import { useEffect, useRef, useState, type RefObject } from 'react'
import styled from 'styled-components'
import { space } from '#/theme/generated/tokens'
import {
  START_FRESH_REFUSAL_TEXT,
  type SessionContinuationDto,
  type SessionStateDto,
} from '@invimport/contracts'
import { useWriteGate, useWritesBlocked } from '#/context'
import type { WriteGate } from '#/lifecycle/write-gate'
import { SessionChat, Paragraph, Small, Button } from '#/components/ui'
import {
  confirmPending,
  editPending,
  noteQueued,
  prependPending,
  useDraftsUnder,
  usePendingMessage,
  usePendingProblem,
  usePendingQueued,
} from '#/processing/pending-messages'
import {
  continuationEnded,
  continuationNeedsSaying,
  continuationNote,
} from '#/processing/continuation'
import {
  chatDraftKey,
  dropPendingSend,
  lotDraftPrefix,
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
  /** The one session this box writes to, or `UNPINNED_SESSION` before any is known. */
  attemptId: string
  /** Whether the lot has moved on from this session, which then takes nothing more. */
  past?: boolean
  /** Whether a verified read names this session as the lot's now. Neither holds until one has. */
  current?: boolean
  /** Whether the lot's current session isn't the one on screen, which the box is then for. */
  elsewhere?: boolean
  /** Turns the box to the lot's current session, though the page doesn't show it yet. */
  writeToCurrent?: () => string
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
  /** Kept naming the draft in the box. */
  boxDraft?: RefObject<string | null>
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
    onSaved,
  }: { sentBefore: boolean; gate: WriteGate | undefined; onSaved: () => void },
): Promise<SendResult<{ seq: string }> | { outcome: 'gone' }> {
  const { text, key, jobId, after } = item
  startPendingSend(session, { text, key, jobId, after, status: 'sending' })
  const result = await attemptSend(send, { sentBefore, gate })
  if (!hasPendingSendKey(session.storeKey, key)) {
    return { outcome: 'gone' }
  }
  if (result.outcome === 'saved') {
    // Before the send settles, so a drawer open only for it never sees neither.
    onSaved()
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
  freshUnsettled?: string,
): { text: string; fresh: boolean } | undefined {
  if (!continuationNeedsSaying(continuation, state)) {
    return undefined
  }
  const text = continuationNote(continuation, lotLabel, freshUnsettled)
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
 * What to say of Start fresh once the button no longer gives the refusal this continuation holds:
 * its read was overtaken or failed, so the refusal may have cleared, or not.
 */
function unsettledAdvice(
  continuation: SessionContinuationDto | undefined,
  freshReason: string | undefined,
) {
  const refusal = continuation?.fresh_refusal
  if (!refusal || !freshReason || freshReason === START_FRESH_REFUSAL_TEXT[refusal]) {
    return undefined
  }

  return freshReason === 'Updating…'
    ? 'Checking whether a fresh session can start.'
    : 'This page can’t tell whether a fresh session can start now.'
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
  current = true,
  elsewhere = false,
  writeToCurrent,
  sendUnavailable,
  readyNow = () => true,
  boxDraft,
}: Props) {
  const gate = useWriteGate()
  const writesBlocked = useWritesBlocked()
  // The last message said here to be queued, and the session it went to.
  const [confirmed, setConfirmed] = useState<{ attemptId: string; text: string } | null>(null)
  // The current session this box is on screen for when an answer comes. Any other box may
  // close at once, as a drawer does.
  const live = useRef<string | null>(null)
  useEffect(() => {
    live.current = current ? attemptId : null
    return () => {
      live.current = null
    }
  }, [current, attemptId])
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
  const lotDrafts = lotDraftPrefix(storeKey, jobId)
  // Text in the box stays there when the lot's session changes under it, still as the draft of
  // the session it was typed for. An empty box moves on.
  const [boxKey, setBoxKey] = useState(draftKey)
  const inBox = usePendingMessage(boxKey)
  const stays = boxKey.startsWith(lotDrafts) && inBox.trim() !== '' && !past
  if (boxKey !== draftKey && !stays) {
    setBoxKey(draftKey)
  }
  // Tells the view which draft it would discard; a ref, since only an event reads it.
  useEffect(() => {
    if (boxDraft) {
      boxDraft.current = boxKey
      return () => {
        boxDraft.current = null
      }
    }
  }, [boxDraft, boxKey])
  const draft = inBox
  const misaddressed = boxKey !== draftKey
  const others = useDraftsUnder(lotDrafts).filter(({ id }) => id !== boxKey)
  const problem = usePendingProblem(boxKey)
  const ownRefusal = problem && `The refused message is back in the message box. ${problem}`
  const throughAnotherLot =
    refused && refused.jobId !== jobId
      ? `“${refused.text}” is back in the message box of the lot it went through. ${refused.problem}`
      : ''
  const refusal = ownRefusal || throughAnotherLot

  const setDraft = (text: string) => editPending(boxKey, text)

  /** Gives a draft to another session; only the operator does. */
  const moveDraft = (from: string, to: string, text: string) => {
    if (from === to) {
      return
    }
    prependPending(to, text)
    confirmPending(from)
  }

  // Only an unconfirmed send needs the box's attention; the history shows the rest.
  const unsettled = useUnsettledSends(storeKey, jobId)
  const unconfirmed = unsettled.filter((send) => send.status === 'unconfirmed')
  // A cancelled session takes no messages, and one kept as history reads nothing sent to it.
  const cancelled = state === 'cancelled' || continuation?.stopped === 'cancelled'
  const closed = cancelled || past || continuationEnded(continuation)
  const closedReason = cancelled
    ? 'This session was cancelled, so it can’t take messages.'
    : 'This session is kept as history, so it can’t take messages.'
  const freshUnsettled = unsettledAdvice(continuation, freshReason)
  const next = nextStep(state, continuation, lotLabel, freshUnsettled)
  const tooLong = draft.length > MAX_MESSAGE
  const sendBlocked =
    writesBlocked !== null || sendUnavailable !== undefined || tooLong || misaddressed || elsewhere

  const session = { storeKey, batchId, attemptId }

  const settled = (
    item: Pick<PendingSend, 'text' | 'key' | 'jobId' | 'after'>,
    to: PendingSendSession,
    result: Awaited<ReturnType<typeof deliver>>,
  ) => {
    setRetryProblem({
      key: item.key,
      problem: result.outcome === 'unconfirmed' ? (result.problem ?? '') : '',
    })
    if (result.outcome === 'refused') {
      const { problem } = result
      // Back as its own session's draft, ahead of anything typed since, where it outlives this page.
      prependPending(chatDraftKey(to.storeKey, item.jobId), item.text, problem)
      dropPendingSend(to.storeKey, item.key)
      setRefused({ jobId: item.jobId, text: item.text, problem })
    }
  }

  /**
   * Says a message was queued: in place, or by name where that could be missed, for a retry or a box
   * that has gone or isn't known to be current. The name is kept for this lot, where it was sent from.
   */
  const confirm = (text: string, to: string, retried: boolean) => {
    if (retried || live.current !== to) {
      noteQueued(recoveredAt, text)
    } else {
      setConfirmed({ attemptId: to, text })
    }
  }

  const submit = (text: string): boolean => {
    if (
      closed ||
      sendBlocked ||
      !readyNow() ||
      unsettledSends(storeKey, jobId).length > 0 ||
      (gate !== undefined && gate.blocked() !== null)
    ) {
      return false
    }
    setConfirmed(null)
    confirmPending(recoveredAt)
    setRefused(null)
    const item = { text, key: keyFor({ jobId, attemptId, text }), jobId, after: newestInboxSeq }
    void deliver(session, item, () => send(text, item.key, jobId, false, attemptId), refresh, {
      sentBefore: false,
      gate,
      onSaved: () => confirm(text, attemptId, false),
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
      item.session.attemptId !== attemptId ||
      elsewhere ||
      !readyNow()
    void deliver(
      item.session,
      item,
      () => send(item.text, item.key, item.jobId, receiptOnly, item.session.attemptId),
      refresh,
      { sentBefore: true, gate, onSaved: () => confirm(item.text, item.session.attemptId, true) },
    ).then((result) => settled(item, item.session, result))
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
          {item.session.attemptId !== attemptId && 'to another session of this lot '}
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
      {/* An earlier session's page leaves the lot's other drafts to its current one. Until a read
          says which this is, they are only shown. */}
      {!past &&
        others.map(({ id, text, problem: why }) => (
          <Unconfirmed role={why ? 'alert' : 'note'} key={id}>
            Draft for {id === draftKey ? 'this' : 'another'} session of this lot: “{text}” {why}
            <span>
              {id !== draftKey &&
                current &&
                !closed &&
                !elsewhere &&
                !misaddressed &&
                attemptId !== UNPINNED_SESSION && (
                  <>
                    <Button type="button" onClick={() => moveDraft(id, draftKey, text)}>
                      Use it for this session
                    </Button>{' '}
                  </>
                )}
              {current && (
                <Button type="button" onClick={() => confirmPending(id)}>
                  Discard draft
                </Button>
              )}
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
      {elsewhere && writeToCurrent && !sendUnavailable && (
        <Paragraph>
          This lot’s current session isn’t shown here yet.{' '}
          <Button
            type="button"
            onClick={() => {
              const current = writeToCurrent()
              if (draft.trim() !== '') {
                moveDraft(boxKey, chatDraftKey(current, jobId), draft)
              }
            }}
          >
            {draft.trim() === '' ? 'Write to that session' : 'Use this draft for that session'}
          </Button>
        </Paragraph>
      )}
      {misaddressed && !closed && !elsewhere && !sendUnavailable && (
        <Paragraph>
          This draft was written for another session of this lot.{' '}
          <Button type="button" onClick={() => moveDraft(boxKey, draftKey, draft)}>
            Use it for this session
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
      {confirmed && (
        <Small role="status">
          {confirmed.attemptId === attemptId
            ? CHAT_CONFIRMATION
            : `“${confirmed.text}” was queued.`}
        </Small>
      )}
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
