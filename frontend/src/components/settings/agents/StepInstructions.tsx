import { useId, useRef, useState, type ChangeEvent, type ClipboardEvent } from 'react'
import { flushSync } from 'react-dom'
import styled from 'styled-components'
import { STEP_INSTRUCTIONS_MAX_CHARACTERS, type AgentInstructionStage } from '@invimport/contracts'
import { Button, Small } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { TextArea } from '#/forms'
import { color, space, type, typeVar } from '#/theme/generated/tokens'
import { FieldMark, FieldProblem } from './FieldMark'
import { STAGE_LABEL } from './provider-form'

/** The count turns amber from here, so the limit is in view before typing stops. */
const NEAR_LIMIT = 900

const CUT_MESSAGE = `${STEP_INSTRUCTIONS_MAX_CHARACTERS.toLocaleString()} characters is the most a step can hold. The pasted text was cut at ${STEP_INSTRUCTIONS_MAX_CHARACTERS.toLocaleString()}.`

function characters(text: string) {
  return [...text].length
}

/** The text with `pasted` put in place of the selection, cut so the whole fits the limit. */
function pastedWithin(text: string, start: number, end: number, pasted: string) {
  const before = text.slice(0, start)
  const after = text.slice(end)
  const room = STEP_INSTRUCTIONS_MAX_CHARACTERS - characters(before) - characters(after)
  const kept = [...pasted].slice(0, Math.max(room, 0)).join('')
  return { text: before + kept + after, caret: before.length + kept.length, cut: kept !== pasted }
}

/**
 * One step's own instructions, under its model and effort. A step without any shows a quiet
 * button that opens an empty box; an emptied box saves as no instructions. The count turns amber
 * from 900; typing stops at 1,000, and a paste past it is cut there with a message.
 */
export function StepInstructions({ stage }: { stage: AgentInstructionStage }) {
  const { form, edited, busy, saved: savedSettings, savedTimes } = useAgentsPageDraft()
  const name = `stage_instructions.${stage}` as const
  // The save count when the operator opened an empty box: a later save closes it if still empty.
  const [openedAt, setOpenedAt] = useState<number | null>(null)
  const open = openedAt === savedTimes
  // Which of two live regions holds the cut message, so a cut repeated in a row is a new
  // announcement rather than the same text again.
  const [cut, setCut] = useState<{ region: 0 | 1; text: string } | null>(null)
  const box = useRef<HTMLTextAreaElement | null>(null)
  const id = useId()
  const label = `Instructions for ${STAGE_LABEL[stage]}`
  const value = form.watch(name)
  // The cut is said only while the box still holds the pasted text it was about.
  const cutIn = cut && cut.text === value ? cut.region : null
  const count = characters(value)
  // The box stays while the step has instructions, saved or typed, or the operator opened it.
  const shown = open || value !== '' || savedSettings.stage_instructions[stage] !== undefined
  const field = form.register(name, { onChange: edited })

  function openBox() {
    flushSync(() => setOpenedAt(savedTimes))
    box.current?.focus()
  }

  /** Typing stops at the limit: an input that would pass it is undone where it was made. */
  function handleChange(event: ChangeEvent<HTMLTextAreaElement>) {
    const target = event.target
    setCut(null)
    if (characters(target.value) > STEP_INSTRUCTIONS_MAX_CHARACTERS) {
      const added = target.value.length - value.length
      const caret = Math.max((target.selectionStart ?? target.value.length) - added, 0)
      target.value = value
      target.setSelectionRange(caret, caret)
      return
    }
    void field.onChange(event)
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const target = event.currentTarget
    // A save in flight holds the box, for a paste as for typing.
    if (target.readOnly) {
      return
    }
    // A textarea holds each line break as one character, however the clipboard wrote it.
    const pasted = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n')
    const next = pastedWithin(target.value, target.selectionStart, target.selectionEnd, pasted)
    if (!next.cut) {
      return
    }
    event.preventDefault()
    form.setValue(name, next.text, { shouldDirty: true })
    target.setSelectionRange(next.caret, next.caret)
    edited()
    setCut((last) => ({ region: last?.region === 0 ? 1 : 0, text: next.text }))
  }

  if (!shown) {
    return (
      <Button type="button" variant="ghost" size="sm" onClick={openBox}>
        <span aria-hidden="true">＋ </span>
        {label}
      </Button>
    )
  }

  const near = count >= NEAR_LIMIT

  return (
    <Box>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Text
        id={id}
        rows={3}
        readOnly={busy}
        aria-describedby={`${id}-help ${id}-count`}
        $near={near}
        {...field}
        ref={(element) => {
          field.ref(element)
          box.current = element
        }}
        onChange={handleChange}
        onPaste={handlePaste}
      />
      <Foot>
        <span>
          <Small id={`${id}-help`}>
            Read by new {STAGE_LABEL[stage]} sessions, after the app’s own rules.
          </Small>{' '}
          <Cut role="status">{cutIn === 0 ? CUT_MESSAGE : ''}</Cut>
          <Cut role="status">{cutIn === 1 ? CUT_MESSAGE : ''}</Cut>
        </span>
        <Count id={`${id}-count`} $near={near}>
          {count.toLocaleString()} / {STEP_INSTRUCTIONS_MAX_CHARACTERS.toLocaleString()}
        </Count>
      </Foot>
      <FieldMark keys={[name]} />
      <FieldProblem keys={[name]} />
    </Box>
  )
}

const Box = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[3]};
  width: 100%;
  min-width: 0;
`

const FieldLabel = styled.label`
  ${type.small}
  font-weight: ${typeVar.bodyStrong.weight};
`

const Text = styled(TextArea)<{ $near: boolean }>`
  border-color: ${({ $near }) => ($near ? color.warn : undefined)};
`

const Foot = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: ${space[2]} ${space[4]};
  small {
    color: ${color.muted};
  }
`

const Count = styled.span<{ $near: boolean }>`
  ${type.mono}
  color: ${({ $near }) => ($near ? color.warn : color.muted)};
`

const Cut = styled.small`
  ${type.small}
  color: ${color.warn};
`
