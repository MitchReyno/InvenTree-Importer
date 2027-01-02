import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import styled from 'styled-components'
import {
  FLAG_TEXT_MAX_CHARACTERS,
  type FlagResolutionDto,
  type LotFlagDto,
} from '@invimport/contracts'
import { Banner, Button, HoldIcon, InfoIcon, Small, media } from '#/components/ui'
import { Label, TextArea } from '#/forms'
import { useReportDirty } from '#/navigation/useReportDirty'
import { useRetainedCommand } from '#/operator/useRetainedCommand'
import { flagSource } from '#/processing/flag-words'
import { space } from '#/theme/generated/tokens'
import { clearOfFooter, LineKind, LineStrip } from './line-strip'

type Props = {
  flag: LotFlagDto
  /** Which of its kind on the lot it is, such as "Problem 2 of 3". */
  name: string
  /** Still open by the latest read; a line with something unsent stays when it isn't. */
  open: boolean
  /** Nothing can be sent from here, not even again. */
  closed: boolean
  /** Whether the batch takes changes at all. */
  canSettle: boolean
  /** Why settling waits, such as a read still landing. */
  waitReason?: string
  /** The same test at the moment of sending. */
  readyNow: () => boolean
  send: (input: FlagResolutionDto, key: string) => Promise<unknown>
  onSettled: () => void
  /** The server refused it, saying why, so what is shown may be out of date. */
  onRefused: (refusal: { code: string | null; message: string }) => void
  /** What was typed or not confirmed was dropped. */
  onDiscarded: () => void
  /** Must be stable: a new one is told the current state again. */
  onDirtyChange: (flag: LotFlagDto, dirty: boolean) => void
  /** The line is going away with focus inside it. */
  onGoneWithFocus: () => void
}

/** One problem or suggestion an agent flagged on a lot, with how to settle it. */
export function FlagLine({
  flag,
  name,
  open,
  closed,
  canSettle,
  waitReason,
  readyNow,
  send,
  onSettled,
  onRefused,
  onDiscarded,
  onDirtyChange,
  onGoneWithFocus,
}: Props) {
  const [answering, setAnswering] = useState(false)
  const [reason, setReason] = useState('')
  const command = useRetainedCommand(send)
  const returning = useRef(false)
  const row = useRef<HTMLDivElement>(null)
  const form = useRef<HTMLDivElement>(null)
  const textId = useId()
  const problem = flag.kind === 'problem'
  const unsent = reason !== '' || command.pending
  const reportDirty = useCallback(
    (dirty: boolean) => onDirtyChange(flag, dirty),
    [flag, onDirtyChange],
  )
  useReportDirty(unsent, reportDirty)

  // Runs as the line leaves, while it is still in the page, so focus has somewhere to go.
  useLayoutEffect(
    () => () => {
      if (row.current?.contains(document.activeElement)) {
        onGoneWithFocus()
      }
    },
    [onGoneWithFocus],
  )

  // The sticky footer would cover the form's buttons as it opens, and as a failure adds a line.
  const failed = command.failure !== null
  useEffect(() => {
    form.current?.scrollIntoView?.({ block: 'nearest' })
  }, [answering, failed])

  function type(value: string) {
    setReason(value)
    reportDirty(value !== '')
  }

  function clear() {
    command.discard()
    setReason('')
    setAnswering(false)
    reportDirty(false)
  }

  function discard() {
    clear()
    onDiscarded()
  }

  function cancel() {
    returning.current = true
    discard()
  }

  /** Cancelling brings the line's own button back, and focus with it. */
  function opener(button: HTMLButtonElement | null) {
    if (button && returning.current) {
      returning.current = false
      button.focus()
    }
  }

  async function settle(attempt: () => Promise<unknown>) {
    // An outcome still unknown is unsent work, which a refresh must not drop.
    reportDirty(true)
    if (await attempt()) {
      clear()
      onSettled()
      return
    }
    reportDirty(reason !== '' || command.hasPendingIntent())
    const refusal = command.failureNow()
    if (!command.hasPendingIntent() && refusal) {
      onRefused(refusal)
    }
  }

  function submit() {
    if (readyNow()) {
      void settle(() => command.submit(problem ? { reason: reason.trim() } : {}))
    }
  }

  const retrying = command.pending && !command.busy
  const failure = command.failure && (
    <div role="alert">
      <Banner tone="bad">
        {command.failure.kind !== 'uncertain'
          ? command.message
          : closed
            ? 'This may not have been saved, and it can’t be sent again from here.'
            : 'This may not have been saved. Try again: it can’t be applied twice.'}
      </Banner>
    </div>
  )
  // One button sends and sends again, so it keeps focus when an outcome is unknown.
  const sender = (
    <Button
      ref={problem ? undefined : opener}
      size="sm"
      busy={command.busy}
      reasonDisplay="quiet"
      disabledReason={command.pending || command.busy ? undefined : waitReason}
      disabled={command.pending ? command.boundary || closed : problem && (!open || !reason.trim())}
      aria-describedby={problem ? undefined : textId}
      onClick={retrying ? () => void settle(() => command.retry()) : submit}
    >
      {retrying ? 'Try again' : problem ? 'Resolve problem' : 'Dismiss'}
    </Button>
  )

  return (
    <Row ref={row} role="group" aria-label={name}>
      <Strip data-tone={problem ? 'hold' : 'quiet'}>
        <LineKind>
          {problem ? <HoldIcon /> : <InfoIcon />}
          {problem ? 'Problem' : 'Suggestion'}
        </LineKind>
        <Words>
          <Text id={textId}>{flag.text}</Text>
          <Small>{flagSource(flag)}</Small>
          {problem && <Small>This lot can’t be approved until you resolve it.</Small>}
        </Words>
        {problem && canSettle && !answering && (
          <Button
            ref={opener}
            size="sm"
            aria-expanded={false}
            aria-describedby={textId}
            onClick={() => setAnswering(true)}
          >
            Resolve
          </Button>
        )}
        {!problem && (canSettle || command.pending) && (
          <Actions>
            {sender}
            {retrying && (
              <Button size="sm" variant="ghost" onClick={cancel}>
                Discard
              </Button>
            )}
          </Actions>
        )}
      </Strip>
      {!problem && failure}
      {answering && (
        <Answer ref={form}>
          <Label>
            How did you settle it?
            <TextArea
              autoFocus
              value={reason}
              maxLength={FLAG_TEXT_MAX_CHARACTERS}
              // Not disabled, which would take the focus from a reason being typed.
              readOnly={!open}
              disabled={command.pending || command.busy}
              onChange={(event) => type(event.target.value)}
            />
          </Label>
          {failure}
          {!open && !command.pending && (
            <Small role="status">
              This problem can’t be resolved here any more, so your reason can’t be sent.
            </Small>
          )}
          <Actions>
            {sender}
            <Button
              size="sm"
              variant="ghost"
              disabled={command.busy}
              onClick={open ? cancel : discard}
            >
              {open ? 'Cancel' : 'Discard my reason'}
            </Button>
          </Actions>
        </Answer>
      )}
    </Row>
  )
}

const Row = styled.div`
  display: grid;
  gap: ${space[3]};
  min-width: 0;
`

const Strip = styled(LineStrip)`
  align-items: flex-start;
  ${media.compact} {
    flex-wrap: wrap;
    align-items: center;
    > :last-child {
      margin-left: auto;
    }
  }
`

const Words = styled.div`
  display: grid;
  flex: 1;
  gap: ${space[1]};
  min-width: 0;
  ${media.compact} {
    flex-basis: 100%;
    order: 1;
  }
`

const Text = styled.span`
  overflow-wrap: anywhere;
  white-space: pre-line;
`

const Answer = styled.div`
  ${clearOfFooter}
  display: grid;
  gap: ${space[3]};
  min-width: 0;
  padding: 0 ${space[4]} ${space[3]};
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[3]};
`
