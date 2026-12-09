import { useState } from 'react'
import styled from 'styled-components'
import { IntakeRequestError } from '@invimport/contracts/client'
import { space } from '#/theme/generated/tokens'
import { sessionContinuation, type SessionStateDto } from '@invimport/contracts'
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
  /** A newer session of the lot has replaced this one, so it is kept as history. */
  replaced?: boolean
  /** The batch's agents are paused: a message waits for Resume before the session reads it. */
  paused?: boolean
  /** The batch is archived: nothing continues until it is resumed. */
  archived?: boolean
  /** The session every send names; `send` must name the same one. */
  attemptId: string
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

/** `unconfirmed` also covers a send discarded or fenced off by a history boundary meanwhile. */
async function deliver(
  session: PendingSendSession,
  item: Pick<PendingSend, 'text' | 'key' | 'after'>,
  send: Props['send'],
  refresh: Props['refresh'],
  gate: WriteGate | undefined,
  onPreDispatchRefusal?: (text: string) => boolean,
): Promise<'saved' | 'refused' | 'unconfirmed'> {
  const { text, key, after } = item
  const dispatchedGen = gate?.generation()
  startPendingSend(session, { text, key, after, status: 'sending' })
  try {
    const receipt = await send(text, key)
    if (!hasPendingSendKey(session.storeKey, key)) {
      return 'unconfirmed'
    }
    // A boundary may begin after the transport fence while the response decodes; never mark the
    // earlier history's send saved or trigger a post-boundary refresh from it.
    if (
      gate !== undefined &&
      (gate.generation() !== dispatchedGen || isBoundaryBlock(gate.blocked()))
    ) {
      settlePendingSend(session.storeKey, { text, key, after, status: 'unconfirmed' })
      return 'unconfirmed'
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
    return 'saved'
  } catch (error) {
    if (!hasPendingSendKey(session.storeKey, key)) {
      return 'unconfirmed'
    }
    // TODO(#464): accept a dispatched refusal only if no history boundary began meanwhile.
    if (notReading(error)) {
      dropPendingSend(session.storeKey, key)
      refresh?.()
      return 'refused'
    }
    if (
      onPreDispatchRefusal !== undefined &&
      error instanceof WritesBlocked &&
      !(error instanceof HistoryChanged && error.dispatched) &&
      onPreDispatchRefusal(text)
    ) {
      dropPendingSend(session.storeKey, key)
      return 'unconfirmed'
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

const PAUSED_CONFIRMATION =
  "Queued. The batch's agents are paused, so the session reads it once you press Resume."

/**
 * What continues a stopped session. A message resumes an interrupted one, as it does a finished
 * one (the session runner's `RESUMABLE` states); the others need a fresh conversation.
 */
const NEXT_STEP: Partial<Record<SessionStateDto, string>> = {
  interrupted:
    'This session was interrupted. Send a message to continue it, or start a fresh session.',
  failed: "This session stopped with an error and can't continue. Start a fresh session to go on.",
  resume_unavailable: "This session can't be resumed. Start a fresh session to go on.",
  waiting_for_login: 'Sign the agent in again, then start a fresh session to go on.',
}

/** An interrupted session in a paused batch: the wake sweep leaves it until Resume. */
const PAUSED_NEXT_STEP =
  "This session was interrupted and the batch's agents are paused. A message you send waits until you press Resume, then continues it. Or start a fresh session."

const REPLACED_NOTE = 'A newer session has taken over from this one. This one is kept as history.'
const ARCHIVED_NOTE = 'The batch is archived. Resume the batch to continue this session.'

type Facts = { state: SessionStateDto; replaced: boolean; paused: boolean; archived: boolean }

const continuationOf = ({ state, replaced, paused, archived }: Facts) =>
  sessionContinuation({ state, current: !replaced, paused, archived })

/** What a queued message means for a session in this state, in its batch now. */
export function chatConfirmation(
  state: SessionStateDto,
  { paused = false }: { paused?: boolean } = {},
) {
  if (continuationOf({ state, replaced: false, paused, archived: false }) === 'paused') {
    return PAUSED_CONFIRMATION
  }
  return confirmation[state] ?? 'Queued. The session resumes to answer.'
}

/**
 * The line above the message box: what continues this session now, and whether Start fresh goes
 * with it. Absent where nothing needs saying.
 */
export function nextStep(facts: Facts): { text: string; fresh: boolean } | undefined {
  const continuation = continuationOf(facts)
  if (continuation === 'replaced') {
    return { text: REPLACED_NOTE, fresh: false }
  }
  const own = NEXT_STEP[facts.state]
  if (!own) {
    return undefined
  }
  // What a message would continue waits for the batch; a fresh session's button says why not.
  const resumable = sessionContinuation({
    state: facts.state,
    current: true,
    paused: false,
    archived: false,
  })
  if (continuation === 'archived' && resumable === 'message') {
    return { text: ARCHIVED_NOTE, fresh: false }
  }
  if (continuation === 'paused') {
    return { text: PAUSED_NEXT_STEP, fresh: true }
  }
  return { text: own, fresh: true }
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
  replaced = false,
  paused = false,
  archived = false,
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
  const [refused, setRefused] = useState<string | null>(null)
  const draftKey = `draft:${storeKey}`
  const draft = usePendingMessage(draftKey)

  const setDraft = (text: string) => editPending(draftKey, text)

  // Only an unconfirmed send needs the box's attention; the history shows the rest.
  const pending = usePendingSends(storeKey).find((send) => send.status === 'unconfirmed')
  // A cancelled session takes no messages, and a replaced one is history: nothing sent is read.
  const closed = state === 'cancelled' || replaced
  const next = nextStep({ state, replaced, paused, archived })
  const sendBlocked = writesBlocked !== null || sendUnavailable !== undefined

  const retryBlocked = writesBlocked !== null || retryUnavailable !== undefined

  const session = { storeKey, batchId, jobId, attemptId }

  const settled = (text: string, outcome: Awaited<ReturnType<typeof deliver>>) => {
    setRefused(outcome === 'refused' ? text : null)
    if (outcome === 'saved') {
      setMessage(chatConfirmation(state, { paused }))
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
    ).then((outcome) => settled(text, outcome))
    return true
  }

  return (
    <Panel>
      {state === 'cancelled' && !replaced ? (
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
        next && (
          <Paragraph>
            {next.text}
            {next.fresh && (
              <>
                {' '}
                History and queued messages will be kept.{' '}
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
        )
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
                void deliver(session, pending, send, refresh, gate).then((outcome) =>
                  settled(pending.text, outcome),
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
          “{refused}” wasn’t sent: this session isn’t reading this lot’s messages now.
        </Small>
      )}
      <SessionChat
        messages={[]}
        draft={draft}
        onDraftChange={setDraft}
        onSend={closed ? () => {} : submit}
        disabled={closed}
        sendDisabled={closed || sendBlocked || hasPendingSend(storeKey)}
        label={label}
        showLog={false}
        maxLength={4096}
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
      {state !== 'cancelled' && sendUnavailable && <Small>{sendUnavailable}</Small>}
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
