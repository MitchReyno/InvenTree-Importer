import styled from 'styled-components'

import type { agentsClient } from '@invimport/contracts/client'

import { Button, Dialog } from '#/components/ui'
import { useWritesBlocked } from '#/context'
import { TextField } from '#/forms'
import { isBoundaryBlock } from '#/lifecycle/write-gate'
import { color, space } from '#/theme/generated/tokens'

import { usePersonalClaudeCredential } from './usePersonalClaudeCredential'

type Props = {
  client: ReturnType<typeof agentsClient>
  /** The VM confirmed a change, or one may have happened; the card reads its status again. */
  onChanged: (configured: boolean | undefined, late?: boolean) => void | Promise<boolean | void>
  onClose: () => void
}

/** The Claude subscription token dialog: the token's status, the token, Save and Remove. */
export function ClaudeTokenDialog({ client, onChanged, onClose }: Props) {
  const blocked = useWritesBlocked()
  const {
    token,
    status,
    phase,
    hasUnsaved,
    hasUnconfirmed,
    message,
    notice,
    readError,
    editToken,
    checkAgain,
    save,
    remove,
  } = usePersonalClaudeCredential({
    client,
    onChanged,
    onClose,
  })
  const ready = status !== undefined && phase === 'idle'

  let state = 'The token’s status couldn’t be read.'
  if (phase === 'checking') {
    state = 'Checking…'
  } else if (status) {
    state = status.configured ? 'A token is saved.' : 'No token is saved.'
  }

  return (
    <Dialog
      title="Claude subscription token"
      onClose={onClose}
      closeDisabled={isBoundaryBlock(blocked) && hasUnsaved}
    >
      <Form
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <p role="status">{state}</p>
        {/* TODO(#502): a token typed during a save is dropped when that save is confirmed. */}
        <TextField
          ref={token}
          label="Subscription token"
          type="password"
          autoComplete="off"
          help="From claude setup-token; it starts sk-ant-oat01-."
          onChange={(event) => editToken(event.target.value)}
        />
        {hasUnconfirmed &&
          !message.includes('didn’t confirm') &&
          (isBoundaryBlock(blocked) || (!message && !readError)) && (
            <Alert role="alert">
              {isBoundaryBlock(blocked)
                ? 'An earlier token change didn’t confirm before the restore; discard to load the restored data and check its status.'
                : 'An earlier token change wasn’t confirmed; check again to read its status.'}
            </Alert>
          )}
        {message && <Alert role="alert">{message}</Alert>}
        {notice && <p role="status">{notice}</p>}
        {readError && <Alert role="alert">{readError}</Alert>}
        <Actions>
          <Button type="submit" variant="primary" disabled={!ready}>
            {phase === 'saving' ? 'Saving…' : status?.configured ? 'Replace token' : 'Save token'}
          </Button>
          {!status && phase === 'idle' && <Button onClick={checkAgain}>Check again</Button>}
          {status?.configured && (
            <Button disabled={!ready} onClick={remove}>
              {phase === 'removing' ? 'Removing…' : 'Remove token'}
            </Button>
          )}
          {blocked === 'update_required' && hasUnsaved && (
            <Button variant="ghost" onClick={onClose}>
              Discard and close
            </Button>
          )}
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

const Alert = styled.p`
  color: ${color.bad};
`
