import { useEffect, useRef, useState } from 'react'
import styled from 'styled-components'
import { QueuedRequest, UnconfirmedRequest } from '#/components/processing/UnconfirmedRequest'
import { sameRecipient, sameSource, type RecordAsk } from '#/processing/agent-requests'
import {
  confirmPending,
  editPending,
  usePendingMessage,
  usePendingQueued,
  useShowsRequest,
} from '#/processing/pending-messages'
import { useAgentRequest } from '#/processing/useAgentRequest'
import { space } from '#/theme/generated/tokens'
import { Button, Small } from '#/components/ui'
import { TextArea } from '#/forms'
import { useReportDirty } from '#/navigation/useReportDirty'
import { useAskReason } from '#/context'

/**
 * Asks the step that proposed a field, through its session's inbox. "Asked" stays until the
 * field's value changes; the reply itself is in the session drawer in Processing. An unsent
 * message is kept (by `storeKey`) when the record closes, and counts as unsaved work; one whose send
 * went unconfirmed stays recoverable even once no session would take a new one.
 */
export function AskControl({
  step,
  value,
  prefill,
  storeKey,
  ask,
  report,
}: {
  step: string
  value: string | null
  prefill: string
  storeKey: string
  ask: RecordAsk
  report?: (dirty: boolean) => void
}) {
  const kept = usePendingMessage(storeKey)
  const [opened, setOpened] = useState(false)
  const open = opened || Boolean(kept)
  // The operator cleared the box, so the suggested words stay out of it.
  const [emptied, setEmptied] = useState(false)
  const text = kept || (emptied ? '' : prefill)
  const [asked, setAsked] = useState(false)
  const request = useAgentRequest(storeKey, ask.send)
  useShowsRequest(storeKey)
  const { busy, unconfirmed, problem } = request
  // Asking waits quietly while the read naming the session is still landing.
  const waitReason = useAskReason()
  const unavailableReason =
    waitReason ?? (ask.recipient ? undefined : `${step} takes no messages about this now.`)
  // A failure keeps the message on screen after the session it names has ended.
  const visible = Boolean(ask.recipient || request.held || problem)
  // Everything a message sent now would be about. "Asked" holds only while all of it is the same.
  // The Capture revision is left out: an unrelated edit doesn't change the question.
  const subject = JSON.stringify([step, value, ask.source.recordKey, ask.recipient])
  const [askedAbout, setAskedAbout] = useState<string | null>(null)
  const stillAbout = askedAbout === subject
  const focus = useRef<'ask' | 'message' | null>(null)
  const messageRef = useRef<HTMLTextAreaElement>(null)
  const askedRef = useRef<HTMLElement>(null)
  const askRef = useRef<HTMLSpanElement>(null)

  // One that arrived about something else, or was sent by an earlier mount, is told by its words.
  const queued = usePendingQueued(storeKey)
  if (queued && !asked && stillAbout) {
    setAsked(true)
  }
  useEffect(() => {
    if (queued && asked) {
      confirmPending(storeKey)
      askedRef.current?.focus()
    }
  }, [queued, asked, storeKey])

  if (asked && !stillAbout) {
    setAsked(false)
  }
  // A sent message isn't an unsaved edit: the page lists it wherever its control goes.
  const dirty = open && visible && !request.held
  // A read can also hide the message, with no event to report from.
  useEffect(() => {
    report?.(dirty)
  }, [dirty, report])
  useReportDirty(dirty, report)

  function changeOpen(next: boolean) {
    setOpened(next)
    setEmptied(false)
    report?.(next)
  }

  async function handleSend() {
    if (unavailableReason || !ask.recipient || !ask.readyNow()) {
      return
    }
    setAskedAbout(subject)
    if (await request.submit(ask.recipient, text.trim(), ask.source)) {
      setOpened(false)
    }
  }

  async function handleRetry() {
    const current =
      !unavailableReason &&
      ask.readyNow() &&
      sameRecipient(request.held!, ask.recipient) &&
      sameSource(request.held!, ask.source)
    if (await request.retry(!current)) {
      setOpened(false)
    }
  }

  function close() {
    request.discard()
    focus.current = 'ask'
    changeOpen(false)
  }

  useEffect(() => {
    if (focus.current === 'message') {
      messageRef.current?.focus()
    } else if (focus.current === 'ask') {
      askRef.current?.querySelector('button')?.focus()
    }
    focus.current = null
  })

  if (asked) {
    return (
      <Small role="status" tabIndex={-1} ref={askedRef}>
        Asked {step}
      </Small>
    )
  }
  const arrived = queued && <QueuedRequest text={queued} onDismiss={request.discard} />
  if (!visible) {
    return arrived || null
  }
  if (!open) {
    return (
      <span ref={askRef}>
        {arrived}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            focus.current = 'message'
            changeOpen(true)
          }}
        >
          Ask {step}
        </Button>
      </span>
    )
  }
  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault()
        void handleSend()
      }}
    >
      <TextArea
        ref={messageRef}
        aria-label={`Message to ${step}`}
        value={text}
        rows={2}
        maxLength={4096}
        disabled={request.held !== null}
        onChange={(event) => {
          const next = event.target.value
          setOpened(true)
          setEmptied(next === '')
          // With no session to send to, the problem keeps the message while it is edited.
          editPending(storeKey, next, ask.recipient ? undefined : problem)
        }}
      />
      {unconfirmed ? (
        <UnconfirmedRequest
          text={text}
          problem={problem}
          onRetry={() => void handleRetry()}
          onDiscard={close}
        />
      ) : (
        <Row>
          <Button
            type="submit"
            size="sm"
            disabled={busy || !text.trim()}
            reasonDisplay="quiet"
            disabledReason={unavailableReason}
          >
            Send to {step}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
          {problem && <Small role="alert">{problem}</Small>}
        </Row>
      )}
    </Form>
  )
}

const Form = styled.form`
  display: grid;
  gap: ${space[2]};
`
const Row = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[2]};
`
