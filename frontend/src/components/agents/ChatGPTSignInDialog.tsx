import styled from 'styled-components'
import type { CredentialHoldDto } from '@invimport/contracts'
import type { agentsClient } from '@invimport/contracts/client'
import { Button, Dialog } from '#/components/ui'
import { color, space, type, typeVar } from '#/theme/generated/tokens'
import { Note, Steps } from './CredentialSteps'
import { DEVICE_URL, useChatGPTSignIn } from './useChatGPTSignIn'

type Props = {
  client: ReturnType<typeof agentsClient>
  /** Codex is signed in now, so a new sign-in replaces that one on save. */
  saved: boolean
  /** The held sign-in the draft already uses, if any. */
  inDraft: string | null
  /** Adds the held sign-in to the draft. */
  onUse: (hold: CredentialHoldDto) => void
  /** Drops the sign-in the draft holds, signing out on save if one is in place; offered when given. */
  onSignOut?: () => void
  onClose: () => void
}

/**
 * The ChatGPT sign-in dialog: the device sign-in's steps, its code, and, once ChatGPT confirms
 * the account, the sign-in the agent VM holds unsaved. "Use this sign-in" adds it to the page's
 * draft; nothing is in place until the page saves.
 */
export function ChatGPTSignInDialog({ client, saved, inDraft, onUse, onSignOut, onClose }: Props) {
  const { state, start, checkAgain, cancel, take } = useChatGPTSignIn({ client, inDraft })

  function use() {
    const hold = take()
    if (hold) {
      onUse(hold)
    }
  }

  return (
    <Dialog title="Sign in to ChatGPT for Codex" onClose={onClose}>
      <Body>
        <Steps>
          <li>
            Turn on Device code authorization for Codex in{' '}
            <a href="https://chatgpt.com/#settings/Security" target="_blank" rel="noreferrer">
              ChatGPT › Settings › Security
            </a>
            . You only need to do this once; if you just turned it on, cancel this sign-in and start
            again.
          </li>
          <li>
            Open{' '}
            <a href={DEVICE_URL} target="_blank" rel="noreferrer">
              auth.openai.com/codex/device
            </a>{' '}
            and sign in with the ChatGPT account whose plan Codex should use.
          </li>
          <li>
            Enter this code there and approve the sign-in:
            {state.phase === 'pending' && state.userCode ? (
              <Code aria-label="Sign-in code">{state.userCode}</Code>
            ) : (
              <NoCode>
                {state.phase === 'ended' || state.phase === 'held'
                  ? 'This code is no longer in use.'
                  : 'Reading the code…'}
              </NoCode>
            )}
          </li>
        </Steps>
        <Note>
          Enter it only on auth.openai.com. It works once and expires after 15 minutes; cancel and
          start again for a new code.
        </Note>
        {state.phase === 'pending' && !state.problem && (
          <p role="status">
            Waiting for you to approve it… Once ChatGPT confirms, Use this sign-in adds it to the
            page, and the page’s Save puts it in place.
          </p>
        )}
        {state.phase === 'pending' && state.problem && <Bad role="alert">{state.problem}</Bad>}
        {state.phase === 'held' && (
          <Good role="status">
            ✓ Signed in.{' '}
            {saved
              ? 'This sign-in replaces the current one when you save the page.'
              : 'This sign-in is saved when you save the page.'}
          </Good>
        )}
        {state.phase === 'ended' && <Bad role="alert">{state.text}</Bad>}
        <Actions>
          {state.phase === 'pending' && <Button onClick={cancel}>Cancel sign-in</Button>}
          {onSignOut && (
            <Button onClick={onSignOut}>
              {saved ? 'Sign out instead' : 'Remove the unsaved sign-in'}
            </Button>
          )}
          <Trailing>
            {state.phase === 'held' && <Button onClick={onClose}>Cancel</Button>}
            {state.phase === 'ended' && (
              <Button variant="primary" onClick={() => void start()}>
                Get a new code
              </Button>
            )}
            {state.phase === 'pending' && state.problem && (
              <Button variant="primary" onClick={checkAgain}>
                Check again
              </Button>
            )}
            {state.phase === 'held' && (
              <Button variant="primary" onClick={use}>
                Use this sign-in
              </Button>
            )}
          </Trailing>
        </Actions>
      </Body>
    </Dialog>
  )
}

const Body = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[5]};
  p {
    margin: 0;
  }
`

const Code = styled.strong`
  display: block;
  margin-top: ${space[2]};
  font-family: ${type.mono};
  font-size: ${typeVar.h2.size};
  letter-spacing: 0.08em;
`

const NoCode = styled.span`
  display: block;
  margin-top: ${space[2]};
  color: ${color.muted};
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
