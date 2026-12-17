import { useRef, useState } from 'react'
import styled from 'styled-components'
import type { CredentialHoldDto } from '@invimport/contracts'
import type { agentsClient } from '@invimport/contracts/client'
import { Button, Dialog } from '#/components/ui'
import { useWritesBlocked } from '#/context'
import { useDraftHandle } from '#/lifecycle/useDraftHandle'
import { isBoundaryBlock } from '#/lifecycle/write-gate'
import { TextField } from '#/forms'
import { color, space } from '#/theme/generated/tokens'
import { kindText, type PastedKind } from './credential-check'
import { CredentialSteps } from './CredentialSteps'
import { useCredentialCheck } from './useCredentialCheck'

type Props = {
  client: ReturnType<typeof agentsClient>
  kind: PastedKind
  /** One is in place now, so a checked one replaces it on save. */
  saved: boolean
  /** Removing the one in place is offered. */
  removable: boolean
  /** The hold the draft already uses for this credential, if any. */
  inDraft: string | null
  /** Adds the checked credential to the draft. */
  onUse: (hold: CredentialHoldDto) => void
  /** Makes removing the saved one a change in the draft. */
  onRemove: () => void
  onClose: () => void
}

function checkedText(hold: CredentialHoldDto, noun: string, vendor: string, saved: boolean) {
  const outcome = saved
    ? `It replaces the saved ${noun} when you save the page.`
    : `It is saved when you save the page.`
  if (hold.checked === 'shape_only') {
    return `The ${noun} has the right shape. ${vendor} checks it when a session first uses it. ${outcome}`
  }
  if (hold.model_count === null) {
    return `The ${noun} works. ${outcome}`
  }
  const models = hold.model_count === 1 ? '1 model' : `${hold.model_count} models`

  return `The ${noun} works: ${models}. ${outcome}`
}

/**
 * A token or key dialog: how to get one, the field, and a check by the agent VM, which holds the
 * checked credential unsaved. "Use this …" adds it to the page's draft; nothing is in place until
 * the page saves.
 */
export function CredentialCheckDialog({
  client,
  kind,
  saved,
  removable,
  inDraft,
  onUse,
  onRemove,
  onClose,
}: Props) {
  const { title, noun, field, vendor } = kindText(kind)
  const pasted = useRef<HTMLInputElement>(null)
  const { state, edited, check, take } = useCredentialCheck({ client, kind, inDraft })
  const checking = state.phase === 'checking'
  const blocked = useWritesBlocked()
  const [typed, setTyped] = useState(false)
  // Text in the field is unsaved input: leaving asks first, and a restore waits for its discard.
  const unsaved = useDraftHandle()
  // After a restore the page's notice offers the discard; nothing here drops or hands on the text.
  const keepOpen = isBoundaryBlock(blocked) && typed

  function submit() {
    const hold = take()
    if (hold) {
      onUse(hold)

      return
    }
    void check(pasted.current?.value.trim() ?? '')
  }

  let action = `Check ${noun}`
  if (checking) {
    action = 'Checking…'
  } else if (state.phase === 'checked') {
    action = `Use this ${noun}`
  } else if (state.phase === 'problem' && state.again) {
    action = 'Check again'
  }

  return (
    <Dialog title={title} onClose={onClose} closeDisabled={keepOpen}>
      <Form
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <CredentialSteps kind={kind} />
        <TextField
          ref={pasted}
          label={field}
          type="password"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            const present = event.target.value !== ''
            unsaved.set(present)
            setTyped(present)
            edited()
          }}
        />
        {checking && <p role="status">Checking the {noun} with the agent VM…</p>}
        {state.phase === 'checked' && (
          <Good role="status">✓ {checkedText(state.hold, noun, vendor, saved)}</Good>
        )}
        {state.phase === 'problem' && <Bad role="alert">{state.text}</Bad>}
        <Actions>
          {removable && (
            <Button onClick={onRemove} disabled={keepOpen}>
              Remove {noun}
            </Button>
          )}
          <Trailing>
            <Button onClick={onClose} disabled={keepOpen}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={checking || keepOpen}>
              {action}
            </Button>
          </Trailing>
        </Actions>
      </Form>
    </Dialog>
  )
}

const Form = styled.form`
  display: flex;
  flex-direction: column;
  gap: ${space[5]};
  p {
    margin: 0;
  }
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[3]};
`

const Trailing = styled.div`
  display: flex;
  gap: ${space[3]};
  margin-left: auto;
`

const Good = styled.p`
  color: ${color.ok};
`

const Bad = styled.p`
  color: ${color.bad};
`
