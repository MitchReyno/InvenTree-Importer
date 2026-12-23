import { useId, useRef, useState } from 'react'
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
import { LineKind, LineStrip } from './line-strip'

type Props = {
  flag: LotFlagDto
  /** Which of its kind on the lot it is, such as "Problem 2 of 3". */
  name: string
  /** Still open by the latest read; a line with something unsent stays when it isn't. */
  open: boolean
  /** Whether the batch takes changes at all. */
  canSettle: boolean
  /** Why settling waits, such as a read still landing. */
  waitReason?: string
  /** The same test at the moment of sending. */
  readyNow: () => boolean
  send: (input: FlagResolutionDto, key: string) => Promise<unknown>
  onSettled: () => void
  /** The server refused it, so what is shown may be out of date. */
  onRefused: () => void
  onDirtyChange: (dirty: boolean) => void
}

/** One problem or suggestion an agent flagged on a lot, with how to settle it. */
export function FlagLine({
  flag,
  name,
  open,
  canSettle,
  waitReason,
  readyNow,
  send,
  onSettled,
  onRefused,
  onDirtyChange,
}: Props) {
  const [answering, setAnswering] = useState(false)
  const [reason, setReason] = useState('')
  const command = useRetainedCommand(send)
  const returning = useRef(false)
  const textId = useId()
  const problem = flag.kind === 'problem'
  const unsent = reason !== '' || command.pending
  useReportDirty(unsent, onDirtyChange)

  function type(value: string) {
    setReason(value)
    onDirtyChange(value !== '')
  }

  function clear() {
    command.discard()
    setReason('')
    setAnswering(false)
    onDirtyChange(false)
  }

  function cancel() {
    returning.current = true
    clear()
  }

  /** Cancelling brings the Resolve button back, and focus with it. */
  function opener(button: HTMLButtonElement | null) {
    if (button && returning.current) {
      returning.current = false
      button.focus()
    }
  }

  async function settle(attempt: () => Promise<unknown>) {
    // An outcome still unknown is unsent work, which a refresh must not drop.
    onDirtyChange(true)
    if (await attempt()) {
      clear()
      onSettled()
      return
    }
    onDirtyChange(reason !== '' || command.hasPendingIntent())
    if (!command.hasPendingIntent()) {
      onRefused()
    }
  }

  function submit() {
    if (readyNow()) {
      void settle(() => command.submit(problem ? { reason: reason.trim() } : {}))
    }
  }

  const retry = command.pending && !command.busy && (
    <Button
      size="sm"
      disabled={command.boundary}
      onClick={() => void settle(() => command.retry())}
    >
      Try again
    </Button>
  )
  const failure = command.failure && (
    <div role="alert">
      <Banner tone="bad">
        {command.failure.kind === 'uncertain'
          ? 'This may not have been saved. Try again: it can’t be applied twice.'
          : command.message}
      </Banner>
    </div>
  )
  const sendProps = {
    size: 'sm' as const,
    busy: command.busy,
    reasonDisplay: 'quiet' as const,
    disabledReason: command.busy ? undefined : waitReason,
    onClick: submit,
  }

  return (
    <Row role="group" aria-label={name}>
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
        {!problem &&
          canSettle &&
          (retry || (
            <Button {...sendProps} aria-describedby={textId}>
              Dismiss
            </Button>
          ))}
      </Strip>
      {!problem && failure}
      {answering && (
        <Answer>
          <Label>
            How did you settle it?
            <TextArea
              autoFocus
              value={reason}
              maxLength={FLAG_TEXT_MAX_CHARACTERS}
              disabled={command.pending || command.busy}
              onChange={(event) => type(event.target.value)}
            />
          </Label>
          {failure}
          {!open && !command.pending && (
            <Small role="status">
              This problem is no longer open, so your reason can’t be sent.
            </Small>
          )}
          <Actions>
            {retry || (
              <Button {...sendProps} disabled={!open || !reason.trim()}>
                Resolve problem
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={command.busy}
              onClick={open ? cancel : clear}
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
