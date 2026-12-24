import styled from 'styled-components'
import { anotherWorkspace, type PageAccess } from '#/access/page-access'
import { Banner } from '#/components/ui/Banner'
import { Button } from '#/components/ui/Button'
import type { AccessControl } from '#/context/AccessContext'
import { space } from '#/theme/generated/tokens'
import { SignInButton } from './SignInButton'
import { SignInWait } from './SignInWait'
import { SIGN_IN_FAILURES } from './sign-in-failures'

function reasonFor(page: PageAccess) {
  if (anotherWorkspace(page)) {
    return {
      title: 'This server now has another operator or InvenTree.',
      text: 'Your unsaved edits can’t be saved here. Copy any you need, then reload.',
    }
  }
  switch (page.answer?.status) {
    case 'access_unverified':
      return {
        title: 'InvenTree can’t confirm your access.',
        text: 'Your unsaved edits are kept.',
      }
    case 'setup_required':
      return {
        title: 'Sign-in isn’t set up on this server any more.',
        text: 'Your unsaved edits are kept.',
      }
    // A denial covers the page instead, and an allowed answer resumes it.
    case 'access_denied':
    case 'configured':
    case 'sign_in_required':
    case undefined:
      return {
        title: 'Your session has ended.',
        text: 'Your unsaved edits are kept. Sign in to carry on.',
      }
  }
}

function NoticeAction({ access }: { access: AccessControl }) {
  if (anotherWorkspace(access.page)) {
    return (
      <Button size="sm" variant="warn" onClick={access.reload}>
        Discard edits and reload
      </Button>
    )
  }
  if (access.page.answer?.status === 'sign_in_required') {
    return <SignInButton access={access} size="sm" variant="secondary" />
  }
  return (
    <Button size="sm" busy={access.checking} onClick={access.checkAgain}>
      Check again
    </Button>
  )
}

/** Why an open page has stopped sending, while its content stays in view, and the way back. */
export function AccessNotice({ access }: { access: AccessControl }) {
  const { page, attempt } = access
  const { title, text } = reasonFor(page)
  const signingIn = page.answer?.status === 'sign_in_required'

  return (
    <Banner tone="warn" action={<NoticeAction access={access} />}>
      <Lines>
        <span>
          <strong>{title}</strong> {text}
        </span>
        {signingIn && attempt.phase === 'waiting' && (
          <>
            <SignInWait />
            <span>
              Logged in to InvenTree but still seeing this? Press the button again, or{' '}
              <a href={attempt.address} target="_blank" rel="noopener noreferrer">
                open the tab
              </a>
              .
            </span>
          </>
        )}
        {signingIn && attempt.phase === 'failed' && (
          <span>{SIGN_IN_FAILURES[attempt.reason].text}</span>
        )}
      </Lines>
    </Banner>
  )
}

const Lines = styled.div`
  display: grid;
  gap: ${space[3]};
`
