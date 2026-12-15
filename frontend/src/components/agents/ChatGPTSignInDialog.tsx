import type { RefObject } from 'react'
import styled from 'styled-components'

import type { agentsClient } from '@invimport/contracts/client'

import { Button, Dialog } from '#/components/ui'
import { useWritesBlocked } from '#/context'
import { isBoundaryBlock } from '#/lifecycle/write-gate'
import { color, space } from '#/theme/generated/tokens'

import { useChatGPTSignIn } from './useChatGPTSignIn'

type Props = {
  cleanupUnconfirmed: RefObject<boolean>
  client: ReturnType<typeof agentsClient>
  /** The VM confirmed the ChatGPT account after a sign-in in the dialog. */
  onConfirmed: () => void
  /** The sign-in may have changed; the card reads its status again. */
  onChanged: () => void | Promise<boolean | void>
  onClose: () => void
  /** The confirmed account is being recorded; nothing can change it until that settles. */
  settling?: boolean
  /** The server couldn't mark Codex's model list as from an earlier sign-in. */
  listNotMarked?: boolean
}

/** The ChatGPT sign-in dialog: the sign-in status, then the device sign-in. */
export function ChatGPTSignInDialog({
  client,
  cleanupUnconfirmed,
  onConfirmed,
  onChanged,
  onClose,
  settling = false,
  listNotMarked = false,
}: Props) {
  const writesBlocked = useWritesBlocked()
  const signIn = useChatGPTSignIn({ client, onConfirmed, onChanged, cleanupUnconfirmed })
  const { busy, shown, shownMessage, request, checkAgain } = signIn
  const blocked = signIn.blocked || settling || signIn.recording

  function account() {
    if (shown?.state === 'connected') {
      return (
        <>
          <p role="status">
            {settling ? 'Signed in to ChatGPT. Updating the model list…' : 'Signed in to ChatGPT'}
          </p>
          <Button disabled={blocked} onClick={() => void request('disconnect')}>
            Disconnect ChatGPT
          </Button>
        </>
      )
    }
    if (shown?.state === 'pending') {
      return (
        <>
          <p>
            Open{' '}
            <a href={shown.verificationUrl} target="_blank" rel="noreferrer">
              OpenAI device verification
            </a>{' '}
            and enter{' '}
            {shown.userCode ? (
              <strong>{shown.userCode}</strong>
            ) : (
              'the code shown here once it is read'
            )}
            . This dialog closes once the agent VM confirms the account.
          </p>
          <Button disabled={blocked} onClick={() => void request('cancel', shown.loginId)}>
            Cancel sign-in
          </Button>
        </>
      )
    }
    if (shown) {
      return (
        <>
          <p role="status">
            {shown.state === 'denied' ? 'Sign-in was declined or expired.' : 'Not signed in.'}
          </p>
          <Button variant="primary" disabled={blocked} onClick={() => void request('start')}>
            Sign in with ChatGPT
          </Button>
        </>
      )
    }
    if (busy) {
      return <p role="status">Checking…</p>
    }
    return (
      <>
        <p role="status">The sign-in status couldn’t be read.</p>
        <Button disabled={blocked} onClick={checkAgain}>
          Check again
        </Button>
      </>
    )
  }

  return (
    <Dialog
      title="Sign in to ChatGPT"
      onClose={onClose}
      closeDisabled={isBoundaryBlock(writesBlocked) && signIn.hasPending}
    >
      <Body>
        <p>
          Enable device code sign-in for Codex in{' '}
          <a href="https://chatgpt.com/#settings/Security" target="_blank" rel="noreferrer">
            ChatGPT Security Settings
          </a>{' '}
          before starting. If you just enabled it, cancel the previous code and start again.
        </p>
        {account()}
        {(listNotMarked || signIn.listNotMarked) && (
          <p role="status">Codex’s model list may be out of date for up to a minute.</p>
        )}
        {signIn.hasUnconfirmed && (isBoundaryBlock(writesBlocked) || !shownMessage) && (
          <Alert role="alert">
            {isBoundaryBlock(writesBlocked)
              ? 'An earlier sign-in change didn’t confirm before the restore; discard to load the restored data and check its status.'
              : 'An earlier sign-in change wasn’t confirmed; check again to read its status.'}
          </Alert>
        )}
        {shownMessage && <Alert role="alert">{shownMessage}</Alert>}
        {writesBlocked === 'update_required' && signIn.hasPending && (
          <Button
            variant="ghost"
            onClick={() => {
              cleanupUnconfirmed.current = false
              onClose()
            }}
          >
            Discard and close
          </Button>
        )}
      </Body>
    </Dialog>
  )
}

const Body = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: ${space[5]};
  p {
    margin: 0;
  }
`

const Alert = styled.p`
  color: ${color.bad};
`
