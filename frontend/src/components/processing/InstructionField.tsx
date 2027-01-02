import { IntakeRequestError } from '@invimport/contracts/client'
import { useEffect, useRef, useState } from 'react'
import styled from 'styled-components'
import { color, size, space, typeVar } from '#/theme/generated/tokens'
import { AiMark, Button, HelpButton, Small, VisuallyHidden } from '#/components/ui'
import { TextArea } from '#/forms'
import { deliveryMessage, type InstructionDelivery } from '#/processing/instruction-delivery'
import type { InstructionText } from '#/capture/types'
import { useReportDirty } from '#/navigation/useReportDirty'

type Props = {
  /** Undefined until the saved instructions are read; never assumed empty. */
  text: string | undefined
  revision: string
  /** Absent where this setup cannot save instructions. */
  instruct: ((edit: InstructionText, revision: string, key: string) => Promise<unknown>) | undefined
  /** Whether the last saved instructions reached the agents; kept by the caller across reloads. */
  delivery?: InstructionDelivery
  /** Sends the saved instructions to the agents again; absent where this setup has none. */
  deliver?: () => void
  onDirtyChange: (dirty: boolean) => void
  /** The saved instructions could not be read, so they are not assumed empty. */
  unavailable?: boolean
  /** Why instructions cannot change here, such as an archived batch. */
  readOnlyReason?: string
  /** Another draft is saving and reloading Processing. */
  locked?: boolean
  /** Why saving is held back, such as another unsaved draft that a save would reload. */
  saveBlockedReason?: string
}

const MAX_CHARACTERS = 8192
/** Refusals of instructions typed over what is no longer saved. */
const CHANGED_SINCE = new Set(['revision_conflict', 'instructions_changed'])

/** Instructions for every agent working on the batch, saved explicitly from Processing. */
export function InstructionField({
  text,
  revision,
  instruct,
  delivery = { status: 'idle' },
  deliver,
  onDirtyChange,
  unavailable = false,
  readOnlyReason,
  saveBlockedReason,
  locked = false,
}: Props) {
  // Null while the field follows the saved instructions, which can arrive after mount.
  const [draft, setDraft] = useState<string | null>(null)
  // The saved text the draft was typed over, which a save may replace.
  const [base, setBase] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  // Save and Discard go once the field is clean, so the focus one held returns to the field.
  // TODO(#2010): a save that reloads the batch remounts this field, which loses the request.
  const returnFocus = useRef(false)
  const loaded = text !== undefined
  const sent = deliveryMessage(delivery)

  // Once the saved instructions catch up with the draft, the field follows them again.
  if (draft !== null && draft === text) {
    setDraft(null)
  }
  const value = draft ?? text ?? ''
  // A draft stays dirty while the saved instructions are unreadable, so the guard holds it.
  const dirty = draft !== null && draft !== text
  // Saved instructions that catch up with the draft make it clean with no event here.
  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])
  useReportDirty(dirty, onDirtyChange)
  useEffect(() => {
    if (!returnFocus.current || dirty || saving) {
      return
    }
    returnFocus.current = false
    // Focus moved elsewhere since stays there.
    if (document.activeElement === document.body) {
      field.current?.focus()
    }
  }, [dirty, saving])

  function discard() {
    returnFocus.current = true
    setDraft(null)
    setError('')
    onDirtyChange(false)
  }

  async function save() {
    if (!instruct) {
      return
    }
    setSaving(true)
    setError('')
    try {
      // The caller resolves after reloading, so the saved text is already the new value.
      await instruct({ text: value, base }, revision, crypto.randomUUID())
      returnFocus.current = true
      setDraft(null)
      onDirtyChange(false)
    } catch (caught) {
      setError(
        caught instanceof IntakeRequestError && CHANGED_SINCE.has(caught.code)
          ? 'The batch changed since these instructions were loaded. Your draft is kept; reload to see the saved version.'
          : 'The instructions could not be saved. Your draft is kept.',
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Field>
      <LabelRow>
        <label htmlFor="batch-instructions">
          <AiMark size="sm">Instructions for the whole batch</AiMark>
        </label>
        <HelpButton
          label="About batch instructions"
          explanation="Instructions guide every agent working on this batch. They do not approve inventory values."
        />
      </LabelRow>
      <Instructions
        ref={field}
        id="batch-instructions"
        rows={1}
        placeholder="e.g. Prefer manufacturer datasheets"
        value={value}
        maxLength={MAX_CHARACTERS}
        disabled={!instruct || !loaded || saving || locked}
        aria-busy={!loaded && !unavailable ? true : undefined}
        onChange={(event) => {
          const next = event.target.value
          const differs = next !== text
          if (draft === null) {
            setBase(text ?? '')
          }
          setDraft(differs ? next : null)
          onDirtyChange(differs)
        }}
      />
      {error && <Problem role="alert">{error}</Problem>}
      {delivery.status === 'pending' && (
        <Small role="status">
          Delivery pending: it is sent once the current state has been read.{' '}
          {deliver && (
            <Button size="sm" variant="link" onClick={deliver}>
              Retry
            </Button>
          )}
        </Small>
      )}
      {delivery.status === 'failed' && (
        <Problem role="alert">
          Saved, but the agents could not be told yet.{' '}
          {deliver && (
            <Button size="sm" variant="link" onClick={deliver}>
              Send to the agents again
            </Button>
          )}
        </Problem>
      )}
      {sent && <Small role="status">{sent}</Small>}
      {!loaded && unavailable && (
        <Problem role="alert">
          The saved instructions are unavailable, so they cannot be changed here right now.
        </Problem>
      )}
      {/* The field waits in place, disabled, so nothing appears in the page while it is read. */}
      {!loaded && !unavailable && <VisuallyHidden role="status">Loading</VisuallyHidden>}
      {dirty && saveBlockedReason && <Small>{saveBlockedReason}</Small>}
      {!instruct && (
        <Small>{readOnlyReason ?? 'Instructions are not available in this setup.'}</Small>
      )}
      {/* Nothing to save until something is typed, so nothing is offered. */}
      {instruct && dirty && (
        <>
          <Actions>
            <Button
              size="sm"
              disabled={!loaded || Boolean(saveBlockedReason)}
              busy={saving}
              onClick={() => void save()}
            >
              Save instructions
            </Button>
            <Button size="sm" variant="ghost" disabled={saving} onClick={discard}>
              Discard changes
            </Button>
          </Actions>
          <Small>
            Saving sends them to the batch's agents: running ones pick them up as they work, and
            finished ones start again to apply them.
          </Small>
        </>
      )}
    </Field>
  )
}

const Field = styled.div`
  display: grid;
  gap: ${space[4]};
  label {
    font-weight: ${typeVar.bodyStrong.weight};
  }
`

/** One line while empty, as tall as its text up to a few lines, then it scrolls. */
const Instructions = styled(TextArea)`
  min-height: ${size.touch};
  max-height: 12em;
  field-sizing: content;
`

const LabelRow = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[3]};
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[4]};
`

const Problem = styled.p`
  margin: 0;
  color: ${color.bad};
`
