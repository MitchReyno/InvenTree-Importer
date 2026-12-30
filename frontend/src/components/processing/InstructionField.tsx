import { IntakeRequestError } from '@invimport/contracts/client'
import { useEffect, useState } from 'react'
import styled from 'styled-components'
import { color, space, typeVar } from '#/theme/generated/tokens'
import { AiMark, Button, HelpButton, Small, VisuallyHidden } from '#/components/ui'
import { TextArea } from '#/forms'
import { deliveryMessage, type InstructionDelivery } from '#/processing/instruction-delivery'
import { useReportDirty } from '#/navigation/useReportDirty'

type Props = {
  /** Undefined until the saved instructions are read; never assumed empty. */
  text: string | undefined
  revision: string
  /** Absent where this setup cannot save instructions. */
  instruct: ((text: string, revision: string, key: string) => Promise<unknown>) | undefined
  /** Whether the last saved instructions reached the agents; kept by the caller across reloads. */
  delivery?: InstructionDelivery
  /** Sends the saved instructions to the agents again; absent where this setup has none. */
  deliver?: () => void
  onDirtyChange: (dirty: boolean) => void
  /** The saved instructions could not be read, so they are not assumed empty. */
  unavailable?: boolean
  /** Why instructions cannot change here, such as an archived batch. */
  readOnlyReason?: string
  /** Another draft is saving. */
  locked?: boolean
  /** Why saving is held back, such as another unsaved draft the save would leave behind. */
  saveBlockedReason?: string
}

const MAX_CHARACTERS = 8192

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
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const loaded = text !== undefined
  const sent = deliveryMessage(delivery)

  // Once the saved instructions catch up with the draft, the field follows them again.
  if (draft !== null && draft === text) {
    setDraft(null)
  }
  const value = draft ?? text ?? ''
  // A draft stays dirty while the saved instructions are unreadable, so the guard holds it.
  const dirty = draft !== null && draft !== text
  // A live read can show the saved text before its save is answered, so the save holds the guard.
  const guarded = dirty || saving
  // Saved instructions that catch up with the draft make it clean with no event here.
  useEffect(() => {
    onDirtyChange(guarded)
  }, [guarded, onDirtyChange])
  useReportDirty(guarded, onDirtyChange)

  function discard() {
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
      // The caller resolves after reading again, so the saved text is already the new value.
      await instruct(value, revision, crypto.randomUUID())
      setDraft(null)
    } catch (caught) {
      setError(
        caught instanceof IntakeRequestError && caught.code === 'revision_conflict'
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
      <TextArea
        id="batch-instructions"
        value={value}
        maxLength={MAX_CHARACTERS}
        disabled={!instruct || !loaded || saving || locked}
        aria-busy={!loaded && !unavailable ? true : undefined}
        onChange={(event) => {
          const next = event.target.value
          const differs = next !== text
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
      {instruct ? (
        <>
          <Actions>
            <Button
              size="sm"
              disabled={!dirty || !loaded || Boolean(saveBlockedReason)}
              busy={saving}
              onClick={() => void save()}
            >
              Save instructions
            </Button>
            <Button size="sm" variant="ghost" disabled={!dirty || saving} onClick={discard}>
              Discard changes
            </Button>
          </Actions>
          <Small>
            Saving sends them to the batch's agents: running ones pick them up as they work, and
            finished ones start again to apply them.
          </Small>
        </>
      ) : (
        <>
          {/* What was typed before the batch closed can only be dropped, and blocks resuming it. */}
          {dirty && (
            <Actions>
              <Button size="sm" variant="ghost" disabled={saving} onClick={discard}>
                Discard changes
              </Button>
            </Actions>
          )}
          <Small>{readOnlyReason ?? 'Instructions are not available in this setup.'}</Small>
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
