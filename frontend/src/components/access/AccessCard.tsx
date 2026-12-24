import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import styled from 'styled-components'
import { missingByRuleset } from '#/access/missing-permissions'
import { anotherWorkspace } from '#/access/page-access'
import { Banner, Button, PageTitle, Panel, Small } from '#/components/ui'
import type { AccessControl } from '#/context'
import { color, radius, space, type } from '#/theme/generated/tokens'
import { SignInButton } from './SignInButton'
import { SignInWait } from './SignInWait'
import { SIGN_IN_FAILURES } from './sign-in-failures'

type AccessCardProps = {
  access: AccessControl
  /** This build can no longer ask for access, only be reloaded. */
  outdated: boolean
  /** The cover's, which focuses the title itself once nothing hidden can react. */
  titleRef?: RefObject<HTMLHeadingElement | null>
}

type Content = { title: string; body: ReactNode; actions: ReactNode }

function CheckAgain({ access, primary = true }: { access: AccessControl; primary?: boolean }) {
  return (
    <Button
      variant={primary ? 'primary' : 'secondary'}
      busy={access.checking}
      onClick={access.checkAgain}
    >
      {access.page.answer?.status === 'access_unverified' ? 'Try again' : 'Check again'}
    </Button>
  )
}

function KeptEdits({ children }: { children: ReactNode }) {
  return (
    <Banner tone="plain" icon="✎">
      {children}
    </Banner>
  )
}

function reloadContent(access: AccessControl, outdated: boolean): Content {
  return {
    title: 'Reload to carry on',
    body: (
      <>
        <Text>
          {outdated
            ? 'Bench Intake was updated while this page was open, so it can’t check your access from here.'
            : 'This server now has another operator or InvenTree, so this page can’t carry on.'}
        </Text>
        {access.unsaved() && <KeptEdits>Reloading loses this tab’s unsaved edits.</KeptEdits>}
      </>
    ),
    actions: (
      <Button variant="primary" onClick={access.reload}>
        {access.unsaved() ? 'Discard edits and reload' : 'Reload'}
      </Button>
    ),
  }
}

function deniedContent(access: AccessControl, signOut: ReactNode): Content {
  const { answer } = access.page
  const missing =
    answer?.mode === 'inventree-login' ? missingByRuleset(answer.missing_permissions) : []

  return {
    title: 'Your InvenTree account does not have the permissions required to use Bench Intake',
    body: (
      <>
        <Text>Missing:</Text>
        <Permissions>
          {missing.map(({ ruleset, label, permissions }) => (
            <li key={ruleset}>
              <strong>{label}</strong>
              <span>{permissions}</span>
            </li>
          ))}
        </Permissions>
        <Small>Ask your InvenTree administrator to add them, then check again.</Small>
      </>
    ),
    actions: (
      <>
        <CheckAgain access={access} />
        {signOut}
      </>
    ),
  }
}

function waitingContent(access: AccessControl, address: string): Content {
  return {
    title: 'Finish in the InvenTree tab',
    body: (
      <>
        <SignInWait />
        <Text>This page continues by itself afterwards.</Text>
        <Small>Logged in to InvenTree but still seeing this? Press the button again.</Small>
      </>
    ),
    actions: (
      <>
        <SignInButton access={access} />
        <a href={address} target="_blank" rel="noopener noreferrer">
          Open the tab
        </a>
      </>
    ),
  }
}

function signedOutContent(access: AccessControl): Content {
  if (access.page.view === 'covered') {
    const elsewhere = access.page.signedOut === 'elsewhere'
    return {
      title: elsewhere ? 'You signed out in another tab' : 'Your session has ended',
      body: access.unsaved() && (
        <KeptEdits>This tab has unsaved edits. Sign in again to get back to them.</KeptEdits>
      ),
      actions: <SignInButton access={access} />,
    }
  }
  if (access.page.signedOut) {
    return {
      title: 'You’re signed out of Bench Intake',
      body: (
        <Text>
          You may still be logged in to InvenTree. Log out there too if you share this computer or
          want to use another account.
        </Text>
      ),
      actions: <SignInButton access={access} />,
    }
  }
  return {
    title: 'Sign in to Bench Intake',
    body: (
      <>
        <Text>Bench Intake uses your InvenTree account.</Text>
        <Small>
          Sign-in opens in a new tab. If InvenTree asks you to log in first, come back here
          afterwards and press the button again.
        </Small>
      </>
    ),
    actions: <SignInButton access={access} size="lg" />,
  }
}

function contentFor(access: AccessControl, outdated: boolean, signOut: ReactNode): Content {
  const { page, attempt } = access
  if (outdated || anotherWorkspace(page)) {
    return reloadContent(access, outdated)
  }
  switch (page.answer?.status) {
    case 'access_denied':
      return deniedContent(access, signOut)
    case 'access_unverified':
      return {
        title: 'Your access couldn’t be checked',
        body: (
          <Text>
            InvenTree didn’t confirm what your account may do. It may be stopped or having a
            problem.
          </Text>
        ),
        actions: (
          <>
            <CheckAgain access={access} />
            {signOut}
          </>
        ),
      }
    case 'setup_required':
      return {
        title: 'Sign-in isn’t set up yet',
        body: (
          <Text>
            This server is missing some of its sign-in settings. Its log names them, and the setup
            guide explains each one.
          </Text>
        ),
        actions: <CheckAgain access={access} primary={false} />,
      }
    case 'sign_in_required':
    case 'configured':
    case undefined:
      return attempt.phase === 'waiting'
        ? waitingContent(access, attempt.address)
        : signedOutContent(access)
  }
}

/**
 * What stands in for the workspace without access: why, and what helps. On a covered page it also
 * says what is kept, and offers to discard it after a sign-out in another tab.
 */
export function AccessCard({ access, outdated, titleRef }: AccessCardProps) {
  const [confirming, setConfirming] = useState(false)
  const { page, attempt, signOutState } = access
  const covered = page.view === 'covered'

  const signOut = (
    <Button
      busy={signOutState === 'busy'}
      onClick={() => (access.unsaved() ? setConfirming(true) : access.signOut())}
    >
      Sign out
    </Button>
  )
  const content = confirming
    ? {
        title: 'Sign out and lose your unsaved edits?',
        body: <Text>You have changes you haven’t saved. Runs already started carry on.</Text>,
        actions: (
          <>
            <Button disabled={signOutState === 'busy'} onClick={() => setConfirming(false)}>
              Keep edits
            </Button>
            <Button variant="warn" busy={signOutState === 'busy'} onClick={access.signOut}>
              Sign out and discard
            </Button>
          </>
        ),
      }
    : contentFor(access, outdated, signOut)
  const refusedWithSession =
    page.answer?.status === 'access_denied' || page.answer?.status === 'access_unverified'
  const ownTitle = useRef<HTMLHeadingElement>(null)
  const heading = titleRef ?? ownTitle
  // Read out what replaced the page, but leave focus alone on a first visit.
  const readOut = useRef(!covered && page.signedOut === null ? content.title : null)
  useEffect(() => {
    if (readOut.current !== content.title) {
      heading.current?.focus()
    }
    readOut.current = content.title
  }, [content.title, heading])
  const failure = attempt.phase === 'failed' ? SIGN_IN_FAILURES[attempt.reason] : undefined

  return (
    <Stage>
      {failure && (
        <div role="alert">
          <Banner tone={failure.tone}>{failure.text}</Banner>
        </div>
      )}
      <Card>
        <Title ref={heading} tabIndex={-1}>
          {content.title}
        </Title>
        {content.body}
        {covered && !confirming && !outdated && refusedWithSession && access.unsaved() && (
          <KeptEdits>Your unsaved edits are kept in this tab.</KeptEdits>
        )}
        {signOutState === 'failed' && <Text role="alert">Sign-out didn’t work. Try again.</Text>}
        <Actions>
          {content.actions}
          {covered && page.signedOut === 'elsewhere' && !outdated && !confirming && (
            <Button variant="warn" onClick={access.discard}>
              Discard edits
            </Button>
          )}
        </Actions>
      </Card>
    </Stage>
  )
}

// literal-allowed: the access card's width from the canvas; no page width token has it
const CARD_WIDTH = '460px'

const Stage = styled.div`
  display: grid;
  gap: ${space[5]};
  width: 100%;
  max-width: ${CARD_WIDTH};
  margin: ${space[8]} auto 0;
`

const Card = styled(Panel)`
  display: grid;
  gap: ${space[5]};
  margin: 0;
`

const Title = styled(PageTitle)`
  margin: 0;
  text-wrap: balance;
  /* Focused by script so its page is read out; it isn't a control. */
  &:focus-visible {
    outline: none;
  }
`

const Text = styled.p`
  margin: 0;
  ${type.body}
`

const Permissions = styled.ul`
  margin: 0;
  padding: 0;
  border: 1px solid ${color.line};
  border-radius: ${radius.input};
  list-style: none;
  li {
    display: flex;
    justify-content: space-between;
    gap: ${space[5]};
    padding: ${space[4]} ${space[5]};
  }
  li + li {
    border-top: 1px solid ${color.line};
  }
  span {
    color: ${color.muted};
  }
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]} ${space[5]};
  padding-top: ${space[2]};
  a {
    color: ${color.accent};
  }
`
